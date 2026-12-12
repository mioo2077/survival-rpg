/**
 * ANCHORS · 入口（幕索引标题栏那颗 CRT 键）
 *
 * 职责只有三件：入口按钮的响应、模块的按需加载、加载失败的重试。
 *   叠层本身的创建/打开/关闭/销毁在 anchors/anchors.js；主程序 js/app.js 不参与存档模块。
 *
 * 加载时序：
 *   - 悬停（pointerenter）/ Tab 聚焦（focus）：只预热，不打开
 *   - 点击：模块就绪后立即打开；加载中再点不会重复注入，也不会丢掉这一次打开请求
 *   - 加载失败：提示「再点一次重试」，入口保持可用；节点只摘掉失败的那颗 script，下次重试重注入
 *   - 模块运行期出错（open() 抛错）：走另一条提示，同样可重试
 *
 * 首屏常驻成本＝本文件；anchors/anchors.js、anchors/anchors.css、成品页都要等真正需要时才请求。
 * 契约：index.html 只留入口键 #bAnchor 与本文件的 script；按钮样式在 css/style.css。
 */
(function () {
  'use strict';

  const SRC = 'anchors/anchors.js?v=20261214';
  const TIP_LOAD = '存档模块加载失败 · 再点一次重试';
  const TIP_RUN = '存档界面没能打开 · 再点一次重试';

  const entry = document.getElementById('bAnchor');
  if (!entry) return;

  let state = 'idle'; // idle | loading | ready
  let pendingOpen = false; // 加载期间点到的那次打开，别丢
  let scriptEl = null;
  let tipTimer = 0;

  function tip(message) {
    let p = document.getElementById('anchorsTip');
    if (!p) {
      p = document.createElement('p');
      p.id = 'anchorsTip';
      p.className = 'sx-anchor-tip';
      p.setAttribute('role', 'status');
      p.setAttribute('aria-live', 'polite');
      (document.getElementById('sheet') || document.body).appendChild(p);
    }
    p.textContent = message;
    p.classList.add('on');
    clearTimeout(tipTimer);
    tipTimer = setTimeout(function () {
      p.classList.remove('on');
    }, 4000);
  }

  /** 模块运行期出错：入口照旧可用，再点一次即可重开 */
  function onOpenFail(err) {
    console.error('[anchors] 打开失败', err);
    tip(TIP_RUN);
  }

  function runOpen() {
    /* 有黑潮转场（anchors/tide.js）就交给它：涨潮 → 满潮换层 → 叠层才出现。
       转场没接手（宿主没加载 / busy）时走原来的直开，界面不会因此打不开。 */
    var dock = window.NM_TIDE_DOCK;
    if (dock && typeof dock.enter === 'function') {
      try {
        if (dock.enter(function () { return Promise.resolve(window.ANCHORS.open()); }, onOpenFail)) return;
      } catch (err) {
        onOpenFail(err);
        return;
      }
    }
    try {
      Promise.resolve(window.ANCHORS.open()).catch(onOpenFail);
    } catch (err) {
      onOpenFail(err);
    }
  }

  function onLoaded() {
    if (!window.ANCHORS || typeof window.ANCHORS.open !== 'function') {
      // 文件到了但模块没起来：按加载失败处理，允许重试
      state = 'idle';
      pendingOpen = false;
      if (scriptEl && scriptEl.parentNode) scriptEl.parentNode.removeChild(scriptEl);
      scriptEl = null;
      tip(TIP_LOAD);
      return;
    }
    state = 'ready';
    if (pendingOpen) {
      pendingOpen = false;
      runOpen();
    }
  }

  function preload() {
    if (state !== 'idle') return; // ready 不用再加载，loading 不重复注入
    state = 'loading';
    const s = document.createElement('script');
    s.src = SRC;
    s.async = true;
    s.setAttribute('data-anchors-js', '');
    s.addEventListener('load', onLoaded, { once: true });
    s.addEventListener(
      'error',
      function () {
        // 只摘掉失败的那颗节点，入口不禁用：下次点击重新注入
        if (s.parentNode) s.parentNode.removeChild(s);
        if (scriptEl === s) scriptEl = null;
        state = 'idle';
        pendingOpen = false;
        tip(TIP_LOAD);
      },
      { once: true }
    );
    scriptEl = s;
    document.body.appendChild(s);
  }

  entry.addEventListener('click', function () {
    if (state === 'ready') {
      runOpen();
      return;
    }
    pendingOpen = true; // 加载中再点：不重复注入，但这次打开要留住
    preload();
  });
  entry.addEventListener('pointerenter', preload);

  // 移动端无悬停：首屏空闲后提前预加载 anchors.js / anchors.css，避免点击 SET 当帧冷启动卡顿
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(preload, { timeout: 2000 });
  } else {
    window.addEventListener('load', function () {
      setTimeout(preload, 1200);
    }, { once: true });
  }

})();
