(() => {
  'use strict';

  const DEFAULT_ADAPTER = Object.freeze({
    schema: 1,
    adapterVersion: '8.0.0-base',
    selectors: Object.freeze({
      questionContainers: Object.freeze(['.questionLi', '.TiMu', '.queBox', '.question-item', '[data-questionid]']),
      optionNodes: Object.freeze(['.answerBg', '.answerBg_dx', '[qid][role="radio"]', '[qid][role="checkbox"]']),
      taskCards: Object.freeze(['.ans-attach-ct']),
      chapterItems: Object.freeze(['.chapter_item', '.catalog_item']),
      nextButtons: Object.freeze(['#prevNextFocusNext', '.prev_next.next', '#next']),
      media: Object.freeze(['video', 'audio']),
    }),
  });

  function parseAdapter() {
    try {
      const raw = document.documentElement && document.documentElement.getAttribute('data-csa-adapter');
      if (!raw) return DEFAULT_ADAPTER;
      const parsed = JSON.parse(decodeURIComponent(raw));
      if (!parsed || parsed.schema !== 1 || !parsed.selectors) return DEFAULT_ADAPTER;
      const selectors = {};
      Object.keys(DEFAULT_ADAPTER.selectors).forEach((key) => {
        const list = Array.isArray(parsed.selectors[key])
          ? parsed.selectors[key]
            .map((item) => String(item || '').trim())
            .filter((item) => item && item.length <= 220 && !/[<>]/.test(item))
            .slice(0, 40)
          : [];
        selectors[key] = list.length ? [...new Set(list)] : DEFAULT_ADAPTER.selectors[key];
      });
      return {
        schema: 1,
        adapterVersion: String(parsed.adapterVersion || DEFAULT_ADAPTER.adapterVersion).slice(0, 40),
        selectors,
      };
    } catch {
      return DEFAULT_ADAPTER;
    }
  }

  window.__CX_ADAPTER__ = parseAdapter();
  window.__CX_SELECTORS__ = (key) => {
    const list = window.__CX_ADAPTER__?.selectors?.[key];
    return Array.isArray(list) && list.length
      ? list.join(',')
      : (DEFAULT_ADAPTER.selectors[key] || []).join(',');
  };
})();
