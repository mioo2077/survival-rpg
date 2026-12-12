/* ============================================================
   TIDE HOST · 黑潮转场的宿主侧
   ------------------------------------------------------------
   转场本体在 anchors/tide-stage.html 里（照 output/tide-transition-demo.handoff.html
   原样复制，只加了一段消息接线）：
     - 它自己全屏浮在 DEMO 之上（#tideLayer，pointer-events:none），平时完全透明
     - 播放由这里 postMessage 触发，三个回调（cover / handoff / done）原样转发回来
   这样转场代码不用改一行，DEMO 也不必把 canvas 逻辑抄一遍。

   接口：NM_TIDE_HOST.play('in'|'out', { onCover, onHandoff(h), onDone }) → bool
        NM_TIDE_HOST.preload()
   ============================================================ */
(function () {
  'use strict';

  /* 改动 tide-stage.html 之后把版本号加一：file:// 下浏览器会缓存 iframe 文档，
     不换 URL 就还跑旧的那份（改了看不见效果）。 */
  var SRC = 'anchors/tide-stage.html?v=6';
  var WATCHDOG = 6000; // 一段转场最多这么久，超时强制解锁，避免 busy 卡死
  var HOLD_MS = 0;     // 退潮结束即收水，不再额外定格等待（原 520 → 90 → 0）

  var frame = null;
  var ready = false;
  var busy = false;
  var hooks = null;
  var pending = null;   // iframe 还没就绪时的那一次请求
  var watchdog = 0;
  var hideTimer = 0;     // 测试版：演完把空壳藏掉，iPhone 上摆着的全屏 iframe 会吞滑动手势

  function build() {
    if (frame) return;
    frame = document.createElement('iframe');
    frame.id = 'tideLayer';
    frame.title = '黑潮转场';
    frame.setAttribute('aria-hidden', 'true');
    // 闲时彻底藏掉：平时透明 + pointer-events:none 在桌面端够用，
    // 但全屏 iframe 在部分手机浏览器里仍会吃手势；转场开始前再亮出来。
    frame.style.display = 'none';
    // 单文件版：转场页由打包脚本内联成 srcdoc；否则按 URL 请求（query 里带版本，绕 file:// 缓存）
    if (window.NM_TIDE_STAGE_SRCDOC) frame.srcdoc = window.NM_TIDE_STAGE_SRCDOC;
    else frame.src = SRC;
    frame.addEventListener('load', function () {
      ready = true;
      if (pending) {
        var p = pending;
        pending = null;
        send(p.dir, p.hooks);
      }
    }, { once: true });
    document.body.appendChild(frame);
  }

  /* 底板（#tideLayer 的底色，值在 css/tide.css）：只在「iframe 已亮、水面首帧未画」期间不透明。
     tide-stage 在水铺满时发 nm:tide-cover，那一刻让位，否则会盖住交班交叉淡化与叠层淡入；
     亮出来之前与异常路径（busy / watchdog）一律复位。
     依赖：nm:tide-cover 必须在水已铺满之后发（现在 tide-stage.html 的 play('in') 满潮那刻发）。 */
  function setFlooded(on) {
    if (!frame) return;
    frame.classList.toggle('tide-flooded', !!on);
  }

  function lock() {
    busy = true;
    clearTimeout(watchdog);
    watchdog = setTimeout(function () {
      busy = false;
      hooks = null;
      setFlooded(false); // 转场没回报就结束了：别把底板留在屏上
    }, WATCHDOG);
  }

  function send(dir, h) {
    hooks = h || null;
    lock();
    clearTimeout(hideTimer); // 测试版：新一轮开播，先撤掉藏空壳的计时
    setFlooded(false); // 还没淹＝底板不透明，接住首帧未画时的漏底
    try { frame.style.display = 'block'; } catch (e) { /* 亮出来再播，转场要画 */ }
    frame.contentWindow.postMessage({ type: 'nm:tide', dir: dir }, '*');
  }

  window.addEventListener('message', function (e) {
    if (!frame || e.source !== frame.contentWindow) return;
    var d = e.data;
    if (!d || typeof d.type !== 'string' || d.type.indexOf('nm:tide') !== 0) return;
    try { if (window.__tlog) window.__tlog(d.type); } catch (err) {}
    var h = hooks;
    switch (d.type) {
      case 'nm:tide-cover':
        // 水已铺满（满潮换层）：底板让位，交班窗口的交叉淡化才看得见
        setFlooded(true);
        if (h && h.onCover) h.onCover(d.dir);
        return;
      case 'nm:tide-handoff':
        if (h && h.onHandoff) h.onHandoff(d.h);
        return;
      case 'nm:tide-flood':
        if (h && h.onFlood) h.onFlood(d.p);
        return;
      case 'nm:tide-done':
        clearTimeout(watchdog);
        busy = false;
        hooks = null;
        if (h && h.onDone) h.onDone(d.dir);
        if (d.dir === 'out') {
          // 退潮的水位会定格在最低处（原演示的设计）：留一会儿再叫它收，
          // 收的动作在 tide 那一侧（向上收 14px + 淡出，不是硬切 display:none）
          setTimeout(function () {
            if (frame && frame.contentWindow) {
              frame.contentWindow.postMessage({ type: 'nm:tide-hide' }, '*');
            }
          }, HOLD_MS);
        }
        // 测试版：演完 800ms 后把空壳藏掉；新开播会先撤计时，不会闪掉转场
        clearTimeout(hideTimer);
        hideTimer = setTimeout(function () {
          if (!busy && frame) { try { frame.style.display = 'none'; } catch (e) {} }
        }, 800);
        return;
      case 'nm:tide-busy':
        clearTimeout(watchdog);
        busy = false;
        hooks = null;
        setFlooded(false); // 这次没演成：别把底板留在屏上
        return;
      default:
        try { if (window.__tlog) window.__tlog(d.type); } catch (err) {} // 测试版：透传 iframe 侧探针
        return;
    }
  });

  window.NM_TIDE_HOST = {
    play: function (dir, opt) {
      if (dir !== 'in' && dir !== 'out') return false;
      if (busy) return false; // 上一段还没跑完：这次不叠戏
      if (!frame) build();
      if (!ready) {
        pending = { dir: dir, hooks: opt || null };
        return true;
      }
      send(dir, opt || null);
      return true;
    },
    preload: function () { build(); },
    /* 兜底用：转场没按预期收尾时，强制让 tide 侧把水面收掉（收拢 + 淡出） */
    hide: function () {
      if (frame && frame.contentWindow) {
        frame.contentWindow.postMessage({ type: 'nm:tide-hide' }, '*');
      }
    },
    get busy() { return busy; }
  };
})();
