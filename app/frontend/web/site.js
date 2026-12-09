/* 网页版的访问统计：记“分析完成”和“点了分轨”的次数，用来看有多少人想要分轨。
   只有在 web/site.json 里填了百度统计的 ID 才会发出去；没填时什么都不做。
   百度统计后台“事件分析”里能看到：分析/完成、分轨/点击。 */
(() => {
  "use strict";
  const GP = (window.GP = window.GP || { stages: {} });
  const EVENTS = { analyze_ok: ["分析", "完成"], split_click: ["分轨", "点击"] };
  GP.track = name => {
    const [category, action] = EVENTS[name] || ["其他", name];
    try {
      if (window._hmt) window._hmt.push(["_trackEvent", category, action]);
    } catch { /* 统计失败不影响使用 */ }
  };
})();
