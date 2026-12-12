/**
 * FX · 落灰粒子（天气层）
 *
 * 与场景无关：容器 .fx 在 #scene 下独立存在，换场景时本层不重建。
 * 参数与改造前完全一致（原 js/app.js buildScene 内的循环）：
 *   26 个 <i>、left 随机 0–100%、时长 9–21s、延迟 -20–0s。
 */
(function () {
  'use strict';
  window.FX = window.FX || {};

  window.FX.ash = {
    mount(el, opt) {
      if (!el) return;
      const n = (opt && opt.count) || 26;
      for (let i = 0; i < n; i += 1) {
        const p = document.createElement('i');
        p.style.cssText =
          'left:' + Math.random() * 100 + '%;animation-duration:' + (9 + Math.random() * 12) +
          's;animation-delay:-' + Math.random() * 20 + 's';
        el.appendChild(p);
      }
    }
  };
})();
