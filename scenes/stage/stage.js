/**
 * STAGE · 场景切换器（最小实现，不做过渡）
 *
 * 行为：
 *   1. 目标场景与当前相同 → 不重建（避免重启 CSS 动画）
 *   2. 不同 → 先移除旧场景，再挂载新场景，同一帧完成
 *   3. 不碰 .fx（天气）/ .lens（镜头）/ .chrome（界面）
 *   4. 挂载后派发 stage:mount，app.js 在该事件里补挂 ASSETS.scene 素材
 *
 * 场景模块契约：window.STAGES[id] = { id, html }  （html 里自带 .layer 层结构）
 */
(function () {
  'use strict';

  let current = null;

  function host() {
    return document.querySelector('#scene .stage');
  }

  window.Stage = {
    show(id) {
      const el = host();
      if (!el) return;
      let key = id || 'road';
      const table = window.STAGES || {};
      if (!table[key]) {
        // 未知场景不能留空：改造前 road 硬编码在 index.html，空 stage 等于左栏全黑
        console.warn('[stage] 未知场景：' + key + '，回落 road');
        key = 'road';
      }
      const mod = table[key];
      if (!mod) {
        console.warn('[stage] 连 road 都没注册，stage 保持原样');
        return;
      }
      if (key === current) return;
      el.innerHTML = '';
      el.dataset.scene = key;
      el.innerHTML = mod.html;
      current = key;
      document.dispatchEvent(new CustomEvent('stage:mount', { detail: { scene: key } }));
    },
    current() {
      return current;
    }
  };
})();
