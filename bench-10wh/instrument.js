// Injected BEFORE any page script via context.addInitScript({ path })
(() => {
  const B = {
    longtasks: [],
    lcp: 0,
    lcpEl: '',
    fcp: 0,
    cls: 0,
    inflight: 0,
    fetchCount: 0,
    lastActivity: performance.now(),
    errors: [],
  };
  window.__bench = B;
  const touch = () => { B.lastActivity = performance.now(); };
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        B.longtasks.push({ start: e.startTime, dur: e.duration });
        touch();
      }
    }).observe({ type: 'longtask', buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.name === 'first-contentful-paint') B.fcp = e.startTime;
      }
    }).observe({ type: 'paint', buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      const es = list.getEntries();
      const e = es[es.length - 1];
      if (e) {
        B.lcp = e.startTime;
        B.lcpEl = e.element ? (e.element.tagName + '.' + (e.element.className || '').toString().slice(0, 60)) : e.url || '';
      }
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (!e.hadRecentInput) B.cls += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
  } catch {}
  const origFetch = window.fetch;
  window.fetch = function (...args) {
    B.inflight++; B.fetchCount++; touch();
    let p;
    try { p = origFetch.apply(this, args); } catch (e) { B.inflight--; touch(); throw e; }
    return p.finally(() => { B.inflight--; touch(); });
  };
  window.addEventListener('error', (e) => { B.errors.push(String(e.message || e.error || 'error')); });
  window.addEventListener('unhandledrejection', (e) => { B.errors.push('rejection: ' + String(e.reason)); });
})();
