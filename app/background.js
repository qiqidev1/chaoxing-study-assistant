// DeepSeek 学习助手 — 后台（MV3 service worker）
//
// 两条互不干扰的链路：
//   1. ds-api   ：内容脚本的模型请求转发（保持原样，避免页面 CSP / CORS 干扰）
//   2. hub-*    ：当前页面采集结果入库；v8 不遍历课程，也不打开后台课程标签
//
// 说明：本文件不会发起任何「提交作业」的请求。

const OFFICIAL_HOSTS = ['api.deepseek.com'];

const HUB_KEY = 'hub_tasks_v1';
const HUB_META = 'hub_meta_v1';
const STUDY_CFG_KEY = 'study_cfg_v2';
const RUNNER_SESSION_KEY = 'ds_runner_session_v1';
const STUDY_CFG_DEFAULTS = Object.freeze({
  enabled: false,
  autoNext: true,
  mode: 'job',
  muted: true,
  rate: 1.5,
  volume: 0,
  jumpMode: 'smart',
  videoQuizMode: 'ai',
  restudy: false,
  forceLearn: false,
  restartAfterDone: false,
  goFirstTask: true,
  autoPlay: true,
  docAuto: true,
  chapterQuiz: true,
  linkAuto: true,
  taskWaitMs: 'auto',
});

try {
  chrome.runtime.onInstalled.addListener(() => {
    chrome.storage.local.remove(['study_cfg_v1', 'hub_msgs_v1'], () => void chrome.runtime.lastError);
    void cleanupLegacyTaskStorage();
  });
} catch (_e) { /* ignore */ }

function loadRunnerSessions() {
  return new Promise((resolve) => {
    try {
      chrome.storage.session.get([RUNNER_SESSION_KEY], (stored) => {
        const value = stored && stored[RUNNER_SESSION_KEY];
        resolve(value && value.tabs && typeof value.tabs === 'object' ? value.tabs : {});
      });
    } catch (_e) {
      resolve({});
    }
  });
}

function saveRunnerSessions(tabs) {
  return new Promise((resolve) => {
    try {
      chrome.storage.session.set({ [RUNNER_SESSION_KEY]: { tabs: tabs || {} } }, () => resolve(true));
    } catch (_e) {
      resolve(false);
    }
  });
}

async function setRunnerSession(tabId, mode) {
  if (tabId == null) return false;
  const tabs = await loadRunnerSessions();
  const key = String(tabId);
  if (mode === 'study' || mode === 'work') tabs[key] = { mode, at: Date.now() };
  else delete tabs[key];
  return saveRunnerSessions(tabs);
}

async function getRunnerSession(tabId) {
  if (tabId == null) return '';
  const tabs = await loadRunnerSessions();
  const hit = tabs[String(tabId)];
  return hit && (hit.mode === 'study' || hit.mode === 'work') ? hit.mode : '';
}

try {
  chrome.tabs.onRemoved.addListener((tabId) => {
    void setRunnerSession(tabId, '');
    manualNavigationHolds.delete(String(tabId));
    quizFrames.delete(tabId);
  });
} catch (_e) { /* ignore */ }

// ---------------------------------------------------------------- ds-api
// 模型接口白名单：官方四家 + 任何公网 https 中转站。
// 只拦截本机/内网地址，避免把本机服务当成模型接口（SSRF 兜底）。
const PRIVATE_HOST_RE = /^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/i;
function isAllowed(url) {
  try {
    const parsed = new URL(url);
    const host = String(parsed.hostname || '').toLowerCase();
    if (!host) return false;
    // 用户自己的本地中转（one-api / LM Studio / Ollama / new-api）常跑在 http://127.0.0.1
    const isLoopback = /^(localhost|127\.0\.0\.1|\[?::1\]?)$/i.test(host);
    if (parsed.protocol !== 'https:' && !(isLoopback && parsed.protocol === 'http:')) return false;
    if (isLoopback) return true;
    if (PRIVATE_HOST_RE.test(host)) return false;
    if (/\.(local|internal|lan|home\.arpa)$/i.test(host)) return false;
    if (OFFICIAL_HOSTS.indexOf(host) !== -1) return true;
    // 其余一律放行：Kimi / OpenAI / Claude / 豆包 / 任意中转站
    return true;
  } catch (_error) {
    return false;
  }
}

// ---------------------------------------------------------------- 本机答题桥
function bridgeHeaders(input) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  Object.entries(input).forEach(([key, value]) => {
    const k = String(key || '').trim();
    if (!k || /[\r\n]/.test(k) || /[\r\n]/.test(String(value || ''))) return;
    out[k] = String(value);
  });
  return out;
}

async function removeBridgeToken() {
  await new Promise((resolve) => {
    chrome.storage.local.remove(['bridge_token_v1'], () => resolve(true));
  });
}

async function bridgeToken(forcePair = false) {
  if (forcePair) await removeBridgeToken();
  const stored = await new Promise((resolve) => {
    chrome.storage.local.get(['bridge_token_v1'], (o) => resolve((o && o.bridge_token_v1) || ''));
  });
  if (stored) return stored;
  try {
    const r = await fetch('http://127.0.0.1:8899/pair', { method: 'GET', cache: 'no-store' });
    const j = await r.json();
    if (j && j.token) {
      await new Promise((resolve) => chrome.storage.local.set({ bridge_token_v1: j.token }, resolve));
      return j.token;
    }
  } catch (_e) { /* panel will report the bridge error */ }
  return '';
}

async function bridgeRequest(url, method, headers, body, credentials) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180000);
  try {
    const response = await fetch(url, {
      method,
      headers,
      body,
      credentials,
      redirect: 'follow',
      signal: controller.signal,
    });
    const buf = await response.arrayBuffer();
    if (buf.byteLength > 8 * 1024 * 1024) throw new Error('响应超过 8MB');
    const responseText = new TextDecoder('utf-8').decode(buf);
    const responseHeaders = [...response.headers.entries()]
      .map(([key, value]) => key + ': ' + value).join('\r\n');
    return {
      ok: true,
      status: response.status,
      statusText: response.statusText,
      responseText,
      responseHeaders,
      finalUrl: response.url,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function bridgeFetch(details, sender) {
  let url;
  try {
    url = new URL(String(details.url || ''));
    if (!/^https?:$/.test(url.protocol)) throw new Error('只允许 http/https 地址');
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
  const method = String(details.method || 'GET').toUpperCase();
  if (!['GET', 'POST'].includes(method)) return { ok: false, error: '桥接请求只允许 GET/POST' };
  const headers = bridgeHeaders(details.headers);
  const body = method === 'POST' ? String(details.data || '') : undefined;
  const localBridge = url.port === '8899' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  if (localBridge) {
    const token = await bridgeToken();
    if (token) headers['X-CX-Token'] = token;
  }
  try {
    const credentials = details.anonymous ? 'omit' : 'include';
    const first = await bridgeRequest(url.toString(), method, headers, body, credentials);
    if (!localBridge || (first.status !== 401 && first.status !== 403)) return first;

    // DSH bridge 重启后 Token 会变化。清除失败凭证、重新配对，并且只重试一次。
    const refreshed = await bridgeToken(true);
    if (!refreshed) return first;
    headers['X-CX-Token'] = refreshed;
    return await bridgeRequest(url.toString(), method, headers, body, credentials);
  } catch (e) {
    const message = String(e && e.message || e);
    return { ok: false, error: message.includes('abort') ? '本机桥接请求超时（180s）' : message };
  }
}

// ---------------------------------------------------------------- 汇总
function taskKey(t) {
  const kind = t.kind || 'work';
  const cid = t.courseId || '';
  const id = t.workId || t.activeId || t.title || '';
  return `${kind}:${cid}:${id}`;
}

const LEGACY_TASK_FIELDS = [
  'files', 'attachmentTexts', 'attachments', 'derived', 'fileTexts', 'pageFiles',
  'pageMaterial', 'docText', 'generatedText', 'uploadedFiles', 'extractedFiles',
  'bodyText',
];

function sanitizeTask(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const task = { ...raw };
  LEGACY_TASK_FIELDS.forEach((key) => delete task[key]);
  return task;
}

function sanitizeTasks(raw) {
  const out = {};
  let changed = false;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { tasks: out, changed: Boolean(raw) };
  }
  Object.entries(raw).forEach(([key, value]) => {
    const task = sanitizeTask(value);
    if (Object.keys(task).length !== Object.keys(value || {}).length) changed = true;
    out[key] = task;
  });
  return { tasks: out, changed };
}

function statusStrength(value) {
  const text = String(value || '');
  if (/已批阅/.test(text)) return 6;
  if (/已完成|已提交|已交|待批阅/.test(text)) return 5;
  if (/未交|未提交|未完成|未开始|待提交|退回|重做/.test(text)) return 4;
  if (/进行中/.test(text)) return 3;
  if (/已过期/.test(text)) return 2;
  if (/已结束/.test(text)) return 1;
  return 0;
}

function mergeTaskStatus(oldValue, newValue) {
  const oldText = String(oldValue || '').trim();
  const newText = String(newValue || '').trim();
  if (!newText) return oldText;
  if (!oldText) return newText;
  // 明确的完成状态可覆盖旧“未提交”；含糊的“已结束”不会把已完成 / 未提交冲掉。
  return statusStrength(newText) >= statusStrength(oldText) ? newText : oldText;
}

// 用 callback 形式读写 storage：MV3 的 service worker 里 Promise 形式在部分
// Edge/Chrome 版本上拿不到返回值，会导致 sendResponse 永远不调用（popup 报
// "message port closed"）。callback 形式各版本都稳。
/** 读学习配置。任何自动推进都必须先过这一关。 */
function loadStudyCfg() {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get([STUDY_CFG_KEY], (o) => {
        const v = (o && o[STUDY_CFG_KEY]) || {};
        resolve({
          ...STUDY_CFG_DEFAULTS,
          ...v,
          enabled: v.enabled === true,
          autoNext: v.autoNext !== false,
          muted: v.muted !== false,
          rate: Number(v.rate) || STUDY_CFG_DEFAULTS.rate,
        });
      });
    } catch (_e) {
      resolve({ ...STUDY_CFG_DEFAULTS });
    }
  });
}

/** 统一闸门：关掉「启用」或「完成后下一节」就一律不点 */
async function studyGate(reason) {
  const cfg = await loadStudyCfg();
  if (!cfg.enabled) return { ok: false, reason: '学习引擎已关闭（enabled=false），不推进', gate: 'enabled', cfg };
  if (!cfg.autoNext) return { ok: false, reason: '自动下一节已关闭（autoNext=false），不推进', gate: 'autoNext', cfg };
  return { ok: true, cfg, reason: String(reason || '') };
}

function loadStore() {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get([HUB_KEY, HUB_META], (o) => {
        const safe = o || {};
        const cleaned = sanitizeTasks(safe[HUB_KEY] || {});
        resolve({ tasks: cleaned.tasks, meta: safe[HUB_META] || {} });
      });
    } catch (_e) {
      resolve({ tasks: {}, meta: {} });
    }
  });
}

function cleanupLegacyTaskStorage() {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get([HUB_KEY], (o) => {
        const cleaned = sanitizeTasks((o || {})[HUB_KEY] || {});
        if (!cleaned.changed) {
          resolve(false);
          return;
        }
        chrome.storage.local.set({ [HUB_KEY]: cleaned.tasks }, () => resolve(true));
      });
    } catch (_e) {
      resolve(false);
    }
  });
}

function saveStore(tasks, meta) {
  return new Promise((resolve) => {
    try {
      const cleaned = sanitizeTasks(tasks || {});
      chrome.storage.local.set({
        [HUB_KEY]: cleaned.tasks,
        [HUB_META]: meta || {},
      }, () => resolve(true));
    } catch (_e) {
      resolve(false);
    }
  });
}

// 把一条页面数据合进库
function mergePayload(tasks, payload) {
  if (!payload) return 0;
  let n = 0;
  if (payload.page === 'worklist' && Array.isArray(payload.tasks)) {
    payload.tasks.forEach((t) => {
      const fresh = sanitizeTask(t);
      const k = taskKey(fresh);
      const old = tasks[k] || {};
      tasks[k] = {
        ...old,
        ...fresh,
        title: fresh.title || old.title || '',
        statusText: mergeTaskStatus(old.statusText, fresh.statusText),
        requirements: old.requirements || '',
        questions: old.questions || [],
        start: old.start || '',
        end: fresh.end || old.end || '',
        detailLoaded: Boolean(old.detailLoaded),
        updatedAt: Date.now(),
      };
      n += 1;
    });
    return n;
  }
  if (payload.page === 'workdetail' || payload.page === 'activity') {
    const k = taskKey(payload);
    const old = tasks[k] || {};
    const fresh = sanitizeTask(payload);
    tasks[k] = {
      ...old,
      ...fresh,
      statusText: mergeTaskStatus(old.statusText, fresh.statusText),
      title: fresh.title || old.title || '',
      requirements: fresh.requirements || old.requirements || '',
      questions: (fresh.questions && fresh.questions.length ? fresh.questions : old.questions) || [],
      end: fresh.end || old.end || '',
      start: fresh.start || old.start || '',
      detailLoaded: true,
      updatedAt: Date.now(),
    };
    return 1;
  }
  return 0;
}

// ---------------------------------------------------------------- 学习引擎中继
// tabId -> { frameId, at }：卡片页所在的帧，推进前要回它要一次「重新扫描」
const studyFrames = new Map();
// tabId -> { frameId, at }：目录帧（mooc2-ans/mycourse/studentcourse），章节推进由它执行点击
const catalogFrames = new Map();
// tabId -> { frameId, at, url }：真正包含课程任务点题目的 /ananas/modules/work 帧
const quizFrames = new Map();
// tabId -> 截止时间：用户刚手动点过目录/下一节时，所有自动推进先让行
const manualNavigationHolds = new Map();
const MANUAL_NAVIGATION_HOLD_MS = 45000;

function manualNavigationBlock(tabId) {
  const until = manualNavigationHolds.get(String(tabId || ''));
  if (!until) return null;
  if (Date.now() >= until) {
    manualNavigationHolds.delete(String(tabId || ''));
    return null;
  }
  return {
    ok: false,
    waiting: true,
    reason: '检测到你刚刚手动切换章节，自动推进暂停让行',
    remainMs: until - Date.now(),
  };
}

function rememberManualNavigation(tabId) {
  if (tabId == null) return 0;
  const until = Date.now() + MANUAL_NAVIGATION_HOLD_MS;
  manualNavigationHolds.set(String(tabId), until);
  return until;
}

/** 往 meta.<section> 里合并一小段状态，读-改-写，失败不抛 */
async function addMeta(section, patch) {
  try {
    const { tasks, meta } = await loadStore();
    meta[section] = { ...(meta[section] || {}), ...patch };
    await saveStore(tasks, meta);
    return true;
  } catch (_e) {
    return false;
  }
}

const catalogLastClick = new Map();

/** 纯判断：依据目录章节列表和用户模式决定要不要跳、跳哪个。不碰 DOM，不改状态 */
function decideCatalogAdvance(chapters, cfg, tabId) {
  const list = Array.isArray(chapters) ? chapters : [];
  const options = cfg && typeof cfg === 'object' ? cfg : {};
  if (!list.length) return { ok: false, reason: '目录里没解析到章节，拒绝推进' };
  const active = list.find((c) => c && c.active);
  if (active && active.hasTask && !active.finished) {
    const progress = active.pending != null
      ? `${active.pending} 个待完成`
      : `${active.done ?? '?'}/${active.total ?? '?'}`;
    return {
      ok: false,
      blocked: true,
      reason: `当前章节「${active.name}」还有未完成任务点（${progress}），拒绝跳章`,
      active,
    };
  }
  const taskChapters = list.filter((c) => c && c.hasTask);
  const unfinished = taskChapters.filter((c) => !c.finished);
  const jumpMode = options.jumpMode || (options.mode === 'manual' ? 'sequential' : 'smart');
  const allowReview = options.restudy === true || options.restartAfterDone === true;
  let next = null;
  if (jumpMode === 'random') {
    const pool = unfinished.length ? unfinished : (allowReview ? taskChapters : []);
    next = pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
  } else if (jumpMode === 'sequential' && active) {
    const later = taskChapters.filter((c) => c.index > active.index && !c.finished);
    next = later[0] || unfinished.find((c) => c.index > active.index) || null;
    if (!next && options.restartAfterDone === true && taskChapters.length) next = taskChapters[0];
  } else {
    next = unfinished[0] || null;
    if (!next && allowReview) {
      const afterActive = active ? taskChapters.find((c) => c.index > active.index) : null;
      next = afterActive || taskChapters[0] || null;
    }
  }
  if (!next) return { ok: false, reason: '目录里没有未完成任务点章节（可能已全部完成）', chapters: list.length };
  const previous = catalogLastClick.get(String(tabId || ''));
  if (previous && previous.index === next.index && Date.now() - previous.at < 30000) {
    return { ok: false, waiting: true, reason: '同一章节刚打开过，等待页面稳定', chapter: next };
  }
  return { ok: true, action: 'click', index: next.index, chapter: next, active: active || null };
}

function rememberCatalogClick(tabId, decision) {
  if (!decision || !decision.ok || !decision.chapter) return;
  catalogLastClick.set(String(tabId || ''), { index: decision.chapter.index, at: Date.now() });
}

/** 章节推进审核：以目录帧的章节完成度为准，当前章节没做完就不许跳，跳也只跳第一个未完成章节 */
async function triggerCatalogAdvance(tabId, reason = '目录推进') {
  const gate = await studyGate(reason);
  if (!gate.ok) {
    await addMeta('study', { lastCatalogBlocked: { at: Date.now(), ...gate } });
    return gate;
  }
  if (!tabId) return { ok: false, reason: '没有目标标签页' };
  const manualHold = manualNavigationBlock(tabId);
  if (manualHold) {
    await addMeta('study', { lastCatalogBlocked: { at: Date.now(), ...manualHold } });
    return manualHold;
  }
  const cf = catalogFrames.get(tabId);
  if (!cf) return { ok: false, reason: '本标签页还没有目录帧上报，拒绝推进（先打开课程章节页）' };

  let r = await sendToFrame(tabId, cf.frameId, { type: 'study-do', cmd: 'chapters' });
  if ((!r || !r.ok) && typeof cf.frameId === 'number') {
    r = await sendToFrame(tabId, cf.frameId, { type: 'study-do', cmd: 'chapters' });
  }
  if (!r || !r.ok) return { ok: false, reason: `目录帧未响应：${(r && r.error) || '未知'}` };

  const chapters = r.chapters || [];
  const decision = decideCatalogAdvance(chapters, gate.cfg, tabId);
  if (!decision.ok) {
    await addMeta('study', { lastCatalogBlocked: { at: Date.now(), ...decision } });
    return decision;
  }

  const click = await sendToFrame(tabId, cf.frameId, { type: 'study-do', cmd: 'click-chapter', index: decision.index });
  rememberCatalogClick(tabId, decision);
  const out = { ok: !!(click && click.ok), reason: (click && click.reason) || '', chapter: decision.chapter, click, trigger: reason, at: Date.now() };
  await addMeta('study', { lastCatalogAdvance: out });
  return out;
}

function sendToFrame(tabId, frameId, msg, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve({ ok: false, error: '帧响应超时' });
    }, timeoutMs);
    try {
      chrome.tabs.sendMessage(tabId, msg, { frameId }, (r) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(r || { ok: false, error: '空响应' });
      });
    } catch (e) {
      if (!done) { done = true; clearTimeout(timer); resolve({ ok: false, error: String(e) }); }
    }
  });
}

function sendQuizCommand(tabId, cmd) {
  const target = quizFrames.get(tabId);
  return (async () => {
    if (target && typeof target.frameId === 'number') {
      const direct = await sendToFrame(
        tabId,
        target.frameId,
        { type: 'study-do', cmd },
        185000,
      );
      if (direct && direct.ok) return direct;
      quizFrames.delete(tabId);
    }
    // 兼容页面刚切换、就绪消息尚未到达的时刻。仅任务点帧会应答，
    // 其他 study.js 帧对 quiz-now / quiz-stop 明确返回 false，避免抢答。
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        resolve({ ok: false, error: '任务点答题帧响应超时' });
      }, 185000);
      try {
        chrome.tabs.sendMessage(tabId, { type: 'study-do', cmd }, (result) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (chrome.runtime.lastError) {
            resolve({
              ok: false,
              error: chrome.runtime.lastError.message || '没有找到可作答的任务点帧',
            });
            return;
          }
          resolve(result || { ok: false, error: '任务点答题帧没有返回结果' });
        });
      } catch (error) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ ok: false, error: String((error && error.message) || error) });
      }
    });
  })();
}

/** 推进审核：重新扫描卡片页 → 全完成才让顶层推进；任一未完成/异常都停住 */
async function triggerAdvance(tabId, reason = '自动推进') {
  const gate = await studyGate(reason);
  if (!gate.ok) {
    await addMeta('study', { lastBlocked: { at: Date.now(), ...gate } });
    if (tabId) await sendToFrame(tabId, 0, { type: 'study-do', cmd: 'advance-blocked', reason: gate.reason, cards: [] }).catch(() => {});
    return gate;
  }
  if (!tabId) return { ok: false, reason: '没有目标标签页' };
  const manualHold = manualNavigationBlock(tabId);
  if (manualHold) {
    await addMeta('study', { lastBlocked: { at: Date.now(), ...manualHold } });
    return manualHold;
  }
  // 不依赖历史上报：直接向卡片框要一次真实扫描（frameId 0 = 顶层，实测卡片页就在顶层）
  let frameId = 0;
  const fr = studyFrames.get(tabId);
  if (fr && typeof fr.frameId === 'number') frameId = fr.frameId;

  let scan = await sendToFrame(tabId, frameId, { type: 'study-do', cmd: 'scan' });
  if ((!scan || !scan.ok) && frameId !== 0) {
    scan = await sendToFrame(tabId, 0, { type: 'study-do', cmd: 'scan' });
  }
  if (!scan || !scan.ok) {
    const why = `重新扫描失败：${(scan && scan.error) || '未知'}`;
    await sendToFrame(tabId, 0, { type: 'study-do', cmd: 'advance-blocked', reason: why, cards: [] }).catch(() => {});
    return { ok: false, reason: why };
  }
  const cards = scan.cards || [];
  const cfg = gate.cfg || {};
  const required = cards.filter((c) => cfg.forceLearn === true || c.isJob !== false);
  const undone = required.filter((c) => !c.finished);
  if (!required.length) {
    const why = '卡片页回报 0 个任务点，拒绝推进';
    await sendToFrame(tabId, 0, { type: 'study-do', cmd: 'advance-blocked', reason: why, cards }).catch(() => {});
    return { ok: false, reason: why };
  }
  if (undone.length) {
    const why = `${undone.length} 个任务点未完成：` + undone.map((c) => `${c.label}「${c.title || ''}」`).join('、');
    await sendToFrame(tabId, 0, { type: 'study-do', cmd: 'advance-blocked', reason: why, cards }).catch(() => {});
    return { ok: false, reason: why, cards };
  }

  const r = await sendToFrame(tabId, 0, { type: 'study-do', cmd: 'advance-ok', cards });
  const out = { ok: !!(r && r.ok), reason: (r && r.reason) || '', advance: r, cards, trigger: reason };
  try {
    loadStore().then(({ tasks, meta }) => {
      meta.study = meta.study || {};
      meta.study.lastAdvance = { at: Date.now(), ...out };
      return saveStore(tasks, meta);
    }).catch(() => {});
  } catch (_e) { /* ignore */ }
  return out;
}


// ---------------------------------------------------------------- 学习通全量扫描
// 作业/考试列表接口（mooc1-2.chaoxing.com）不带 CORS 头，页面里 fetch 会被拦；
// service worker 有 host_permissions，fetch 会带 persist:chaoxing 的 Cookie，所以放在这里跑。
const CX_ORIGIN = 'https://mooc1-2.chaoxing.com';

async function cxJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const r = await fetch(url, { credentials: 'include', cache: 'no-store', redirect: 'follow', signal: controller.signal });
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
        name: String(c.name || '').trim(),
        teacher: String(c.teacherfactor || ''),
        image: String(c.imageurl || ''),
      };
      if (!rec.classId) return;
      if (out.some((x) => x.classId === rec.classId && x.courseId === rec.courseId)) return;
      out.push(rec);
    });
  });
  return out;
}

// 接口结构在不同学校/版本间会变：递归找“对象数组，元素带 id + 标题”的那一层。
function cxFindList(node, depth) {
  const d = depth || 0;
  if (!node || d > 5) return null;
  if (Array.isArray(node)) {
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
    + '&courseId=' + encodeURIComponent(cls.courseId) + '&isdisplaytable=2&mooc=1&ut=s&pageIndex=1';
  const r = await cxJson(base);
  const row = { courseId: cls.courseId, classId: cls.classId, name: cls.name, ok: r.ok, status: r.status, len: r.len, error: r.error || '', works: [], head: '' };
  if (r.ok && r.json) {
    const list = cxFindList(r.json, 0);
    if (Array.isArray(list)) {
      row.works = list.map((it) => cxNormWork(it, cls, 'work')).filter((w) => w.id);
    }
    if (!row.works.length) row.head = String(r.text || '').slice(0, 400);
  } else if (!r.ok) {
    row.head = String(r.text || '').slice(0, 400);
  }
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
      step: 'work', courseId: cls.courseId, classId: cls.classId, name: cls.name,
      ok: w.ok, status: w.status, len: w.len, error: w.error, count: w.works.length, head: w.head,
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

// ---------------------------------------------------------------- 消息入口
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === 'study-answer-question') {
    bridgeFetch({
      url: 'http://127.0.0.1:8899/study/answer',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: JSON.stringify(message.payload || {}),
    }, sender).then((r) => {
      if (!r.ok) {
        sendResponse(r);
        return;
      }
      try { sendResponse(JSON.parse(r.responseText || '{}')); }
      catch (e) { sendResponse({ ok: false, error: '答题桥接返回非 JSON：' + String(e && e.message || e) }); }
    }).catch((e) => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }

  // 作业页「AI 答疑」：只把当前页面和题目文字上下文交给本机 bridge 的 /chat
  if (message.type === 'hub-ask') {
    const body = {
      messages: message.messages || [],
      context: message.context || {},
      sessionId: message.sessionId || 'cx-page',
    };
    if (message.previewOnly) body.previewOnly = true;
    bridgeFetch({
      url: 'http://127.0.0.1:8899/chat',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: JSON.stringify(body),
    }, sender).then((r) => {
      if (!r.ok) {
        sendResponse(r);
        return;
      }
      try { sendResponse(JSON.parse(r.responseText || '{}')); }
      catch (e) { sendResponse({ ok: false, error: '对话桥接返回非 JSON：' + String(e && e.message || e) }); }
    }).catch((e) => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }

  if (message.type === 'cx-scan-all') {
    cxScanBatch(message.offset, message.limit)
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  // ---- 当前标签的一次性运行状态：标签关闭或浏览器重启后自动消失
  if (message.type === 'runner-session-get' || message.type === 'runner-session-set') {
    const tabId = sender && sender.tab ? sender.tab.id : null;
    if (message.type === 'runner-session-get') {
      getRunnerSession(tabId)
        .then((mode) => sendResponse({ ok: true, mode }))
        .catch(() => sendResponse({ ok: false, mode: '' }));
    } else {
      const mode = message.mode === 'study' || message.mode === 'work' ? message.mode : '';
      setRunnerSession(tabId, mode)
        .then(() => sendResponse({ ok: true, mode }))
        .catch(() => sendResponse({ ok: false, mode: '' }));
    }
    return true;
  }

  // ---- 一键自动：内容脚本要一次带门禁的推进判定（复用 triggerAdvance，不新增逻辑）
  if (message.type === 'autopilot-advance') {
    const apTabId = sender && sender.tab ? sender.tab.id : null;
    if (apTabId == null) {
      sendResponse({ ok: false, reason: '没有来源标签页' });
      return false;
    }
    triggerAdvance(apTabId, 'autopilot')
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, reason: String((e && e.message) || e) }));
    return true;
  }

  // ---- ds-api（原样保留）
  if (message.type === 'ds-ping') {
    sendResponse({ ok: true, pong: Date.now() });
    return false;
  }

  if (message.type === 'ds-api') {
    const url = String(message.url || '').trim();
    if (!isAllowed(url, message.host)) {
      sendResponse({ ok: false, status: 0, text: `接口地址不被允许（只接受 https，或本机 127.0.0.1 中转）：${url}` });
      return false;
    }
    (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 180000);
      try {
        const response = await fetch(url, {
          method: 'POST',
          signal: controller.signal,
          headers:
            message.headers && typeof message.headers === 'object'
              ? message.headers
              : { 'Content-Type': 'application/json' },
          body: typeof message.body === 'string' ? message.body : JSON.stringify(message.body || {}),
        });
        const text = await response.text();
        sendResponse({ ok: response.ok, status: response.status, text });
      } catch (error) {
        const m2 = String((error && error.message) || error);
        sendResponse({ ok: false, status: 0, text: m2.indexOf('abort') !== -1 ? '请求超时（180s）' : m2 });
      } finally {
        clearTimeout(timer);
      }
    })();
    return true;
  }

  // ---- 页面主动上报
  if (message.type === 'hub-report') {
    const payload = message.payload || {};
    // 顺手把「用户自己在看的页」也记下来（不阻塞）
    if (payload.page === 'worklist' || payload.page === 'workdetail' || payload.page === 'activity') {
      loadStore()
        .then(({ tasks, meta }) => {
          mergePayload(tasks, payload);
          return saveStore(tasks, meta);
        })
        .catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }

  // ---- 读库
  if (message.type === 'hub-get') {
    loadStore()
      .then((o) => sendResponse({ ok: true, ...o }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }

  // ---- 清库
  if (message.type === 'hub-clear') {
    chrome.storage.local.remove([HUB_KEY, HUB_META, 'hub_msgs_v1'], () => sendResponse({ ok: true }));
    return true;
  }

  // ---- 学习引擎：人脸识别提示。暂停由页面脚本完成，这里只负责通知当前页面。
  if (message.type === 'study-face-detected') {
    const payload = message.payload || {};
    const body = String(payload.text || '自动刷课已暂停，请回到学习通完成验证。').slice(0, 240);
    const tabId = sender && sender.tab ? sender.tab.id : null;
    if (tabId == null) {
      sendResponse({ ok: false, error: '没有来源标签页' });
      return false;
    }
    chrome.tabs.sendMessage(tabId, {
      type: 'study-face-notice',
      payload: { ...payload, text: body },
    }, () => {
      void chrome.runtime.lastError;
      sendResponse({ ok: true, delivered: true });
    });
    return true;
  }

  // ---- 用户手动切换章节后，后台推进也必须让行，避免不同 frame 抢点击。
  if (message.type === 'study-manual-navigation') {
    const tabId = sender && sender.tab ? sender.tab.id : null;
    const until = rememberManualNavigation(tabId);
    addMeta('study', {
      manualNavigation: {
        at: Date.now(),
        until,
        url: String((message.payload && message.payload.url) || ''),
      },
    }).catch(() => {});
    sendResponse({ ok: tabId != null, until });
    return false;
  }

  // ---- 学习引擎：播放恢复状态。只记录并回报给主页面，不改变用户暂停状态。
  if (message.type === 'study-playback-status') {
    const payload = message.payload || {};
    const tabId = sender && sender.tab ? sender.tab.id : null;
    const record = {
      at: Date.now(),
      phase: String(payload.phase || ''),
      reason: String(payload.reason || '').slice(0, 180),
      attempts: Number(payload.attempts || 0),
      error: String(payload.error || '').slice(0, 180),
      recovered: payload.recovered === true,
      url: String(payload.url || ''),
    };
    addMeta('study', { lastPlayback: record }).catch(() => {});
    if (tabId != null) {
      try {
        chrome.tabs.sendMessage(tabId, { type: 'study-playback-notice', payload: record }, () => {
          void chrome.runtime.lastError;
        });
      } catch (_e) { /* tab may be closing */ }
    }
    sendResponse({ ok: true });
    return false;
  }

  // ---- 学习引擎：任务点上报（每个章节页扫一次就报）
  if (message.type === 'study-report') {
    const payload = message.payload || {};
    const tabUrl = (sender && sender.tab && sender.tab.url) || payload.url || '';
    const tabId = sender && sender.tab ? sender.tab.id : null;
    const frameId = typeof sender.frameId === 'number' ? sender.frameId : null;
    // 目录帧单独记，章节推进只认它
    if (tabId != null && frameId != null && payload.page === 'catalog') {
      catalogFrames.set(tabId, { frameId, at: Date.now(), chapters: (payload.chapters || []).length });
    }
    // 记住卡片页所在帧，推进时要回它重新扫描
    if (tabId != null && frameId != null && payload.page !== 'blocked' && payload.page !== 'advanced') {
      studyFrames.set(tabId, { frameId, at: Date.now() });
    }
    loadStore()
      .then(({ tasks, meta }) => {
        meta.study = meta.study || {};
        meta.study.frame = { tabId, frameId, at: Date.now() };
        meta.study.lastScan = {
          at: Date.now(),
          url: payload.url || tabUrl,
          cards: payload.cards || [],
          courseId: (String(tabUrl).match(/courseid=(\d+)/i) || [])[1] || '',
          chapterId: (String(tabUrl).match(/knowledgeid=(\d+)/i) || [])[1] || '',
        };
        if (payload.page === 'blocked') meta.study.lastBlocked = { at: Date.now(), reason: payload.reason || '', url: payload.url || tabUrl };
        if (payload.page === 'advanced') meta.study.lastAdvanced = { at: Date.now(), catalog: payload.catalog || null, url: payload.url || tabUrl };
        return saveStore(tasks, meta);
      })
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }

  // ---- 学习引擎：壳页上报章节列表 → background 只做判断（DOM 由壳页读同源 iframe）
  if (message.type === 'study-catalog-decide') {
    const chapters = (message.payload && message.payload.chapters) || [];
    const tabId = sender && sender.tab ? sender.tab.id : null;
    // 关掉「启用」或「完成后下一节」时，连判断都不做，直接拒绝（手动 next 同受此限）
    (async () => {
      const gate = await studyGate('壳页目录判断');
      if (!gate.ok) {
        addMeta('study', { lastCatalogBlocked: { at: Date.now(), ...gate } }).catch(() => {});
        try { sendResponse(gate); } catch (_e) { /* 端口已关 */ }
        return;
      }
      const d = decideCatalogAdvance(chapters, gate.cfg, tabId);
      if (d && d.ok) rememberCatalogClick(tabId, d);
      addMeta('study', { lastCatalogDecision: { at: Date.now(), tabId, ok: d.ok, reason: d.reason || '', chapter: d.chapter ? d.chapter.name : '' } }).catch(() => {});
      try { sendResponse(d); } catch (_e) { /* 端口已关 */ }
    })();
    return true;
  }

  // ---- 学习引擎：顶部壳页就绪 → 由 background 决定是否 gated 切章
  if (message.type === 'study-shell-ready') {
    const tabId = sender && sender.tab ? sender.tab.id : (message.tabId ? Number(message.tabId) : null);
    const finish = (r) => { try { sendResponse(r); } catch (_e) { /* 端口已关 */ } };
    triggerCatalogAdvance(tabId, '壳页就绪')
      .then(finish)
      .catch((e) => finish({ ok: false, reason: String((e && e.message) || e) }));
    return true;
  }

  // ---- 学习引擎：手动触发一次目录 gated 推进（面板/调试用）
  if (message.type === 'study-catalog-advance') {
    const tabId = message.tabId ? Number(message.tabId) : (sender && sender.tab ? sender.tab.id : null);
    const finish = (r) => { try { sendResponse(r); } catch (_e) { /* 端口已关 */ } };
    triggerCatalogAdvance(tabId, '面板手动触发目录推进')
      .then(finish)
      .catch((e) => finish({ ok: false, reason: String((e && e.message) || e) }));
    return true;
  }

  // ---- 学习引擎：卡片页全部完成 → 让 background 中继给顶层核验并推进
  if (message.type === 'study-cards-done') {
    const tabId = sender && sender.tab ? sender.tab.id : null;
    triggerAdvance(tabId, '卡片页全部完成')
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, reason: String((e && e.message) || e) }));
    return true;
  }

  // ---- 学习引擎：手动触发一次 gated 推进（面板/调试用）
  if (message.type === 'study-advance') {
    const finish = (r) => { try { sendResponse(r); } catch (e) { /* 端口已关 */ } };
    const ownTab = sender && sender.tab;
    // 扩展自己的页面（popup/选项页）不算学习目标，必须另找
    const usable = ownTab && ownTab.id != null && ownTab.url && !/^chrome-extension:/i.test(ownTab.url) ? ownTab.id : null;
    const explicit = message && message.tabId ? Number(message.tabId) : null;
    (async () => {
      let tabId = explicit || usable;
      if (!tabId) {
        tabId = await new Promise((res) => {
          chrome.tabs.query({ active: true, currentWindow: true }, (ts) => res(ts && ts[0] ? ts[0].id : null));
        });
      }
      if (!tabId) return { ok: false, reason: '没有目标标签页' };
      return await triggerAdvance(tabId, '面板手动触发');
    })()
      .then(finish)
      .catch((e) => finish({ ok: false, reason: String((e && e.message) || e) }));
    return true;
  }

  // ---- 学习引擎：媒体播放结束
  if (message.type === 'study-media-ended') {
    loadStore()
      .then(({ tasks, meta }) => {
        meta.study = meta.study || {};
        meta.study.lastEnded = { at: Date.now(), url: (message.payload || {}).url || '' };
        return saveStore(tasks, meta);
      })
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }

  // ---- 学习引擎：读/写配置
  if (message.type === 'study-get-cfg') {
    chrome.storage.local.get([STUDY_CFG_KEY], (r) => {
      sendResponse({ ok: true, cfg: (r && r[STUDY_CFG_KEY]) || null });
    });
    return true;
  }

  if (message.type === 'study-set-cfg') {
    const next = (message.cfg && typeof message.cfg === 'object') ? message.cfg : {};
    chrome.storage.local.set({ [STUDY_CFG_KEY]: next }, () => {
      if (chrome.runtime.lastError) { sendResponse({ ok: false, error: chrome.runtime.lastError.message }); return; }
      sendResponse({ ok: true, cfg: next });
    });
    return true;
  }

  if (message.type === 'study-quiz-ready') {
    const tabId = sender && sender.tab ? sender.tab.id : null;
    const frameId = sender && typeof sender.frameId === 'number' ? sender.frameId : null;
    if (tabId == null || frameId == null) {
      sendResponse({ ok: false, error: '任务点答题帧缺少标签页或帧编号' });
      return false;
    }
    quizFrames.set(tabId, {
      frameId,
      at: Date.now(),
      url: String((message.payload && message.payload.url) || ''),
    });
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'study-quiz-status') {
    const tabId = sender && sender.tab ? sender.tab.id : null;
    if (tabId == null) {
      sendResponse({ ok: false, error: '没有来源标签页' });
      return false;
    }
    try {
      chrome.tabs.sendMessage(tabId, {
        type: 'study-quiz-notice',
        payload: message.payload || {},
      }, { frameId: 0 }, () => {
        void chrome.runtime.lastError;
        sendResponse({ ok: true });
      });
    } catch (error) {
      sendResponse({ ok: false, error: String((error && error.message) || error) });
    }
    return true;
  }

  // ---- 任务点题一键识别与作答：广播给当前标签内的任务点帧。
  // 普通作业仍由 content.js 的现有自动答题流程处理，永不自动提交。
  if (message.type === 'study-quiz-now' || message.type === 'study-quiz-stop') {
    const tabId = sender && sender.tab ? sender.tab.id : (message.tabId ? Number(message.tabId) : null);
    if (tabId == null) {
      sendResponse({ ok: false, error: '没有来源标签页' });
      return false;
    }
    const cmd = message.type === 'study-quiz-stop' ? 'quiz-stop' : 'quiz-now';
    sendQuizCommand(tabId, cmd)
      .then((result) => sendResponse(result || { ok: false, error: '任务点答题引擎未响应' }))
      .catch((error) => sendResponse({ ok: false, error: String((error && error.message) || error) }));
    return true;
  }

  // ---- 学习引擎：对当前标签广播一条指令（apply / next / state）
  if (message.type === 'study-command') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab) { sendResponse({ ok: false, error: '没有活动标签页' }); return; }
      chrome.tabs.sendMessage(tab.id, { type: 'study-do', cmd: message.cmd || 'state' }, (r) => {
        if (chrome.runtime.lastError) {
          sendResponse({ ok: false, error: '当前页没有学习引擎（不是任务点页面）' });
          return;
        }
        sendResponse({ ok: true, result: r });
      });
    });
    return true;
  }

  return false;
});
