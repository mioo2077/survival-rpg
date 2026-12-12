/**
 * STAGE · 城市场景（四层 SVG：sky / far / mid / near）
 *
 * 内容为原城市场景的四层内联 SVG（原先的改前快照 .backup-pre-scene 已删除，本文件即唯一副本），
 * 未删减、未改写：
 *   - 四层顺序 sky → far → mid → near（视差按 .layer 的 DOM 顺序算位移，顺序不能变）
 *   - mid 层里的 4 个 .win 是窗灯，闪烁规则（.win / .win:nth-child(2n)）在 css/style.css 的公共层规则里
 *   - 层样式（.layer 外扩 3%、svg 铺满）也在 css/style.css，两场景共用，所以本场景没有独立 CSS
 */
(function () {
  'use strict';
  window.STAGES = window.STAGES || {};

  const HTML = [
    '<div class="layer" data-k="sky"><svg viewBox="0 0 600 800" preserveAspectRatio="xMidYMax slice"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0b0a0c"/><stop offset=".55" stop-color="#26191a"/><stop offset=".85" stop-color="#6a3c24"/></linearGradient><radialGradient id="h"><stop offset="0" stop-color="#e0903f" stop-opacity=".55"/><stop offset="1" stop-color="#e0903f" stop-opacity="0"/></radialGradient></defs><rect width="600" height="800" fill="url(#g)"/><circle cx="390" cy="520" r="280" fill="url(#h)"/><circle cx="400" cy="470" r="34" fill="#e8c9a0" opacity=".3"/></svg></div>',
    '<div class="layer" data-k="far"><svg viewBox="0 0 600 800" preserveAspectRatio="xMidYMax slice"><path fill="#1b1313" d="M0 800V560h40v-60h30v40h40v-70h30v50h50v-90h25v70h45v40h40v-60h40v40h60v-70h30v60h50v50h60v-70h30v50h30v260z"/></svg></div>',
    '<div class="layer" data-k="mid"><svg viewBox="0 0 600 800" preserveAspectRatio="xMidYMax slice"><path fill="#0f0b0b" d="M0 800V640l20-30 40 10 10-100 50-20 10 60 20-12 10 152h100V600l30-10 10-50 50-20 10 60 20-5 5 125h85v-70l30-30 20 10 10-70 50-10 20 30v270z"/><g fill="#e0903f"><rect class="win" x="82" y="548" width="9" height="13"/><rect class="win" x="318" y="566" width="9" height="13"/><rect class="win" x="327" y="590" width="9" height="13"/><rect class="win" x="538" y="578" width="9" height="13"/></g></svg></div>',
    '<div class="layer" data-k="near"><svg viewBox="0 0 600 800" preserveAspectRatio="xMidYMax slice"><path d="M470 520h7v250h-7zM440 540h70v5h-70z" fill="#060505"/><path d="M440 545Q300 600 160 570M510 545Q560 590 600 580" stroke="#060505" fill="none" stroke-width="1.5"/><path fill="#060505" d="M0 800V740l50-5 40 15 60-20 70 18 80-8 80 12 70-17 70 13 80-18v70z"/></svg></div>'
  ].join('');

  window.STAGES.city = { id: 'city', html: HTML };
})();
