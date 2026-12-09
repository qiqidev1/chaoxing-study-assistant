// 学习通助手 —— 采集器（content script，注入所有 frame）
// 职责：
//   1. 识别当前页面类型（课程页 / 作业列表 / 作业详情 / 活动详情）
//   2. 把页面里的任务结构化成 JSON 上报给 background
//   3. 在顶层页面注入一个小浮窗，显示本页采集结果
// 不改动 content.js 的答题逻辑，两者互不依赖。

(() => {
  'use strict';

  if (window.__CX_HUB__) return;
  window.__CX_HUB__ = true;

  const IS_TOP = (() => {
    try {
      return window.top === window;
    } catch (_e) {
      return false;
    }
  })();

  // ---------------------------------------------------------------- 工具
  const clean = (s) =>
    String(s || '')
      .replace(/[\u200b\ufeff\u00a0]/g, '')
      .replace(/[ \t\u3000]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

  const txt = (el) => (el ? clean(el.innerText || el.textContent || '') : '');

  // 把答题编辑器（UEditor）从副本里摘掉，否则会读到「段落格式/字体/字号」工具栏
  function stripEditor(el) {
    if (!el) return null;
    const c = el.cloneNode(true);
    c.querySelectorAll(
      '.edui-editor, .eidtDiv, .edui-default, .edui-toolbar, [id^="edui"], iframe, textarea, script, style'
    ).forEach((n) => n.remove());
    return c;
  }

  const txtNoEditor = (el) => txt(stripEditor(el));

  const qs = (sel, root) => {
    try {
      return (root || document).querySelector(sel);
    } catch (_e) {
      return null;
    }
  };

  const qsa = (sel, root) => {
    try {
      return Array.from((root || document).querySelectorAll(sel));
    } catch (_e) {
      return [];
    }
  };

  function absoluteUrl(raw) {
    const value = String(raw || '').trim();
    if (!value) return '';
    try {
      return new URL(value, location.href).href;
    } catch (_e) {
      return value;
    }
  }

  // 从 URL 里拿课程上下文（列表页和详情页参数名不完全一样）
  function ctxOf(url) {
    const u = String(url || location.href);
    const pick = (k) => {
      const m = u.match(new RegExp('[?&]' + k + '=([^&#]+)', 'i'));
      return m ? decodeURIComponent(m[1]) : '';
    };
    return {
      courseId: pick('courseId') || pick('courseid'),
      classId: pick('classId') || pick('clazzid') || pick('classid'),
      cpi: pick('cpi'),
      workId: pick('workId'),
      answerId: pick('answerId'),
      activeId: pick('activeId'),
    };
  }

  // ---------------------------------------------------------------- 页面识别
  function detectPage() {
    const url = location.href;
    if (/\/page\/renwuNew\//i.test(url) || /activeId=/i.test(url)) return 'activity';
    if (/\/mooc2\/work\/(task|dowork)/i.test(url) || /\/work\/(doHomeWork|dowork|studentWork)/i.test(url)) {
      return 'workdetail';
    }
    if (qs('.fanyaMarking') || qs('.questionLi') || qs('.mark_title')) return 'workdetail';
    if (/\/mooc2\/work\/list/i.test(url) || qs('.bottomList')) return 'worklist';
    if (/stucoursemiddle|\/mycourse\/stu/i.test(url)) return 'course';
    if (/visit\/interaction/i.test(url)) return 'interaction';
    return 'other';
  }

  const DATE_TIME_RE = /(?:20\d{2}[-/.])?\d{1,2}[-/.]\d{1,2}(?:\s+|T)\d{1,2}:\d{2}/;

  function dateTimeIn(text) {
    const m = String(text || '').match(DATE_TIME_RE);
    return m ? m[0].replace(/^20\d{2}[-/.]/, '') : '';
  }

  function courseNameFromPage() {
    const node = qs(
      '.course-name, .courseName, .course_name, .course-title, .courseTitle, ' +
      '.mark_course, .prev_name, .course_header .title'
    );
    return clean(txt(node)).slice(0, 80);
  }

  // ---------------------------------------------------------------- 作业列表
  function parseWorkList() {
    const out = [];
    const ctx = ctxOf(location.href);
    const courseName = courseNameFromPage();
    qsa('.bottomList li').forEach((li) => {
      const href = absoluteUrl(li.getAttribute('data') || '');
      const title = txt(qs('.overHidden2', li)) || txt(qs('p', li));
      const statusText = txt(qs('.status', li));
      const remain = txt(qs('.time', li));
      const timeText = remain || txt(li);
      const end = dateTimeIn(timeText);
      const mW = href.match(/workId=(\d+)/i);
      const mA = href.match(/activeId=(\d+)/i) || href.match(/activeid=(\d+)/i);
      const kind = mW ? 'work' : mA ? 'activity' : 'other';
      if (!title) return;
      out.push({
        kind,
        title,
        href,
        statusText,
        remain,
        end,
        workId: mW ? mW[1] : '',
        activeId: mA ? mA[1] : '',
        courseName,
        courseId: ctx.courseId,
        classId: ctx.classId,
        cpi: ctx.cpi,
        at: Date.now(),
      });
    });
    return out;
  }

  // ---------------------------------------------------------------- 作业详情
  const STATUS_RE = /未交|未提交|未完成|未开始|待提交|待批阅|已交|已提交|已完成|已过期|退回|重做|进行中/;

  function parseWorkDetail() {
    const root = qs('.fanyaMarking') || qs('.TiMu') || document.body;
    const title =
      txt(qs('.mark_title', root)) || txt(qs('.mark_title')) || txt(qs('h1')) || clean(document.title);
    const infoText = txt(qs('.infoHead', root));

    const startM = infoText.match(
      /(?:作答时间|开始时间|发布时间|开放时间)[:：]?\s*((?:20\d{2}[-/.])?\d{1,2}[-/.]\d{1,2}(?:\s+|T)\d{1,2}:\d{2})/
    );
    const endM = infoText.match(
      /(?:至|截止(?:时间|日期)?)[:：]?\s*((?:20\d{2}[-/.])?\d{1,2}[-/.]\d{1,2}(?:\s+|T)\d{1,2}:\d{2})/
    );

    const statusText = (infoText.match(STATUS_RE) || [''])[0];
    const qtyM = infoText.match(/题量[:：]\s*(\d+)/);
    const scoreM = infoText.match(/满分[:：]\s*(\d+)/);

    // 老师的要求说明：作业说明 / 题目说明 之后到第一个题型之前的正文
    let requirements = '';
    const nodes = qsa('.mark_content, .workDes, .desTxt, .tit', root);
    for (const n of nodes) {
      const t = txtNoEditor(n);
      if (t && t.length > requirements.length) requirements = t;
    }
    if (!requirements) {
      const body = txtNoEditor(root);
      const m = body.match(/作业说明[:：]\s*([\s\S]*?)(?:一[.、]|二[.、]|$)/);
      if (m) requirements = clean(m[1]);
    }

    const questions = [];
    qsa('.questionLi', root).forEach((q, i) => {
      const typeWord = (q.getAttribute('typename') || '').trim() || '';
      const qid = q.getAttribute('data') || q.id.replace(/^question/i, '') || String(i + 1);
      // 题干：整题净化文本，先摘掉 .mark_name（装的是「1. (简答题)」）
      const node = stripEditor(q);
      if (node) node.querySelectorAll('.mark_name').forEach((n) => n.remove());
      let stem = node ? clean(node.innerText) : '';
      stem = stem.split('我的答案：')[0].split('我的答案:')[0];
      stem = clean(stem);
      if (/^(单选题|多选题|判断题|填空题|简答题|论述题|计算题|其它|其他|名词解释)$/.test(stem)) stem = '';

      const options = [];
      qsa('.answerBg, .optionLi', q).forEach((o, oi) => {
        const letter = txt(qs('.num_option, .num_option_dx, .optionNum', o)) || '';
        const text = txt(qs('.answer_p, .optionTxt, .optionText', o)) || txt(o);
        if (letter || text) options.push({ letter: clean(letter).replace(/[^A-Za-z]/g, ''), text: clean(text) });
        if (oi > 30) return;
      });

      questions.push({ qid, type: typeWord, stem, options });
    });

    const ctx = ctxOf(location.href);
    const courseName = courseNameFromPage();

    return {
      page: 'workdetail',
      kind: 'work',
      title,
      courseName,
      statusText,
      start: startM ? startM[1].replace(/^20\d{2}[-/.]/, '') : '',
      end: endM ? endM[1].replace(/^20\d{2}[-/.]/, '') : '',
      qty: qtyM ? Number(qtyM[1]) : questions.length,
      score: scoreM ? Number(scoreM[1]) : null,
      requirements,
      questions,
      href: location.href,
      workId: ctx.workId,
      courseId: ctx.courseId,
      classId: ctx.classId,
      cpi: ctx.cpi,
      at: Date.now(),
    };
  }

  // ---------------------------------------------------------------- 活动详情（移动端 H5）
  function parseActivity() {
    const body = txtNoEditor(document.body);
    const lines = body.split('\n').map((s) => s.trim()).filter(Boolean);
    const timeM = body.match(DATE_TIME_RE);
    const statusM = body.match(/已结束|进行中|未开始|已提交|未提交|已交|未交/);

    const ctx = ctxOf(location.href);
    const courseName = courseNameFromPage();
    return {
      page: 'activity',
      kind: 'activity',
      title: '', // 由列表页标题覆盖（H5 的 document.title 固定是「分组任务」）
      courseName,
      statusText: statusM ? statusM[0] : '',
      timeText: timeM ? timeM[1] : '',
      end: timeM ? timeM[0].replace(/^20\d{2}[-/.]/, '') : '',
      requirements: body.slice(0, 3000),
      questions: [],
      href: location.href,
      activeId: ctx.activeId,
      courseId: ctx.courseId,
      classId: ctx.classId,
      cpi: ctx.cpi,
      at: Date.now(),
    };
  }

  // ---------------------------------------------------------------- 课程页
  function parseCoursePage() {
    const ctx = ctxOf(location.href);
    const links = [];
    qsa('a[href*="stucoursemiddle"], a[href*="mycourse/stu"]').forEach((a) => {
      const href = a.getAttribute('href') || '';
      if (href) links.push(href);
    });
    return {
      page: 'course',
      title: clean(document.title),
      entry: links[0] || '',
      courseId: ctx.courseId,
      classId: ctx.classId,
      cpi: ctx.cpi,
      at: Date.now(),
    };
  }

  function parseInteraction() {
    const seen = new Set();
    const courses = [];
    qsa('a[href*="stucoursemiddle"]').forEach((a) => {
      const href = a.getAttribute('href') || '';
      if (!/stucoursemiddle/i.test(href)) return;
      // 同一门课页面上有两个链接（封面链接 + 课程名链接），按 courseid+clazzid 去重
      const m = href.match(/courseid=(\d+).*?clazzid=(\d+)/i);
      const key = m ? `${m[1]}_${m[2]}` : href;
      if (seen.has(key)) return;
      seen.add(key);

      // 课程名在 .course / .course-info 卡片里的 .course-name；封面链接本身没有文字，
      // 所以三种来源依次兜底，否则会退化成显示 courseId。
      const card = a.closest('.course, .course-info, li') || a.parentElement;
      let name = '';
      if (card) name = txt(qs('.course-name', card)) || txt(qs('.name, h3, .title', card));
      if (!name) name = clean(a.innerText || '').split('\n')[0].slice(0, 40);
      if (!name) name = clean(a.getAttribute('title') || '');

      courses.push({ name: clean(name).slice(0, 60), href });
    });
    return { page: 'interaction', title: clean(document.title), courses, at: Date.now() };
  }

  // ---------------------------------------------------------------- 上报
  function collect() {
    const page = detectPage();
    let payload = null;
    try {
      if (page === 'worklist') payload = { page, tasks: parseWorkList(), ctx: ctxOf(location.href), at: Date.now() };
      else if (page === 'workdetail') payload = parseWorkDetail();
      else if (page === 'activity') payload = parseActivity();
      else if (page === 'course') payload = parseCoursePage();
      else if (page === 'interaction') payload = parseInteraction();
      else payload = { page: 'other', title: clean(document.title), at: Date.now() };
    } catch (e) {
      payload = { page, error: String((e && e.message) || e), at: Date.now() };
    }
    payload.frameUrl = location.href;
    payload.isTop = IS_TOP;
    return payload;
  }

  function report(payload) {
    try {
      chrome.runtime.sendMessage({ type: 'hub-report', payload }, () => void chrome.runtime.lastError);
    } catch (_e) {
      /* SW 未就绪时忽略 */
    }
  }

  // 页面是 SPA 或异步渲染：等 DOM 稳定后再上报一次
  let reported = false;
  function scheduleReport(delay) {
    setTimeout(() => {
      const p = collect();
      // 列表页可能还在渲染，条数为 0 就再等一轮
      const empty = (p.page === 'worklist' && (!p.tasks || !p.tasks.length)) ||
                    (p.page === 'workdetail' && !p.title);
      if (empty && !reported) {
        reported = true;
        setTimeout(() => report(collect()), 2500);
        return;
      }
      report(p);
    }, delay);
  }

  // ---------------------------------------------------------------- 统一入口
  // 页面上只保留 content.js 的一个「学习通助手」胶囊；
  // hub 不再挂独立悬浮件，只把本页任务快照放进 isolated world 变量供主面板渲染。
  function publishSnapshot() {
    if (!IS_TOP) return;
    try {
      const p = collect();
      window.__CX_HUB__ = { page: p.page, at: Date.now(), payload: p };
      document.documentElement.setAttribute('data-cx-hub-page', String(p.page || 'other'));
    } catch (_e) {
      /* 页面切换瞬间取值失败，忽略 */
    }
  }

  // ---------------------------------------------------------------- 入口
  if (IS_TOP) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', publishSnapshot, { once: true });
    } else {
      publishSnapshot();
    }
    setInterval(publishSnapshot, 8000);
    scheduleReport(1500);
  } else {
    // iframe 里（作业列表/详情常住在跨子域 iframe）：只上报，不画 UI
    scheduleReport(1800);
  }

})();
