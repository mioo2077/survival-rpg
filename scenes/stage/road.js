/**
 * STAGE · 公路场景 DOM
 * 结构原样保留改造前的四层嵌套：.road > .layer(×4) > .rs-*
 *   - .layer 的三层嵌套是尺寸计算的一部分（.rs-* 的百分比以 .layer 为基准），不要压平
 *   - .layer 同时是视差（app.js 按 DOM 顺序取 .layer）与素材接口（data-k）的挂点
 */
(function () {
  'use strict';
  window.STAGES = window.STAGES || {};

  window.STAGES.road = {
    id: 'road',
    html:
      '<div class="road" aria-hidden="true">' +
      '<div class="layer" data-k="sky"><div class="rs-sky"></div></div>' +
      '<div class="layer" data-k="far"><div class="rs-ground"></div></div>' +
      '<div class="layer" data-k="mid"><div class="rs-pulse"></div><div class="rs-road"></div><div class="rs-edge"></div></div>' +
      '<div class="layer" data-k="near"><div class="rs-pole"></div><div class="rs-sign"></div></div>' +
      '<div class="rs-scan"></div>' +
      '<div class="rs-vig"></div>' +
      '</div>'
  };
})();
