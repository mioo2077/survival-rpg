/**
 * DRAGSCROLL · 阅读区 / 抽屉的拖拽滚动
 *
 * 问题（实测）：#read 只有原生滚动，鼠标按住拖的时候浏览器做的是「选字」，
 * scrollTop 一动不动，于是只剩滚轮一条路；右缘自绘墨条只有 3px 宽，
 * 原生滚动条又整条透明，触屏之外的设备基本没法「滑」。
 *
 * 做法：在 #read 与 #sbody 上做「抓纸」式拖拽——
 *  - 只接管鼠标（pointerType === 'mouse' 且左键），触摸一律放给原生滚动，
 *    所以手机上原来的惯性滑动、overscroll 一点没变；
 *  - 竖向位移超过 6px 才算拖拽，低于阈值不接管：双击选词、正常选字照旧；
 *  - 横拖（|dx| > |dy|）直接放弃，不跟文本选择抢；
 *  - 进入拖拽后清掉已有选区并给 body 加 .nm-dragging（user-select:none），
 *    拖动中不再选中正文；
 *  - 拖拽结束时吞掉尾随的那一次 click，避免从卡片/选项上起手拖动时误触发。
 *
 * 与主程序无耦合：只是两个容器的指针事件监听，不读 app.js 的 S。
 * 契约：index.html 里排在 js/app.js 之后即可；样式只需 style.css 的 body.nm-dragging。
 */
(function () {
  'use strict';

  const THRESH = 6;        // 竖向位移阈值（px）
  const RAIL = '#sbRail';  // 右缘墨条自己处理拖拽，别抢
  const DRAG_CLASS = 'nm-dragging';

  const containers = () => [
    document.getElementById('read'),
    document.getElementById('sbody')
  ].filter(Boolean);

  function attach(sc) {
    let armed = false;      // 手指/鼠标已按下
    let dragging = false;   // 已越过阈值，进入拖拽
    let startX = 0, startY = 0, startTop = 0, pid = null;
    let killClick = null;

    function endDrag() {
      armed = false;
      dragging = false;
      document.body.classList.remove(DRAG_CLASS);
      if (pid !== null) {
        try { sc.releasePointerCapture(pid); } catch (e) { /* 已经释放 */ }
      }
      pid = null;
    }

    sc.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse') return;   // 只认鼠标：触摸一律走原生滚动
      if (e.button !== 0) return;                                // 只认左键
      if (e.target.closest && e.target.closest(RAIL)) return;    // 墨条自己拖
      armed = true;
      dragging = false;
      startX = e.clientX;
      startY = e.clientY;
      startTop = sc.scrollTop;
      pid = e.pointerId;
    }, { passive: true });

    sc.addEventListener('pointermove', function (e) {
      if (!armed || e.pointerId !== pid) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;

      if (!dragging) {
        if (Math.abs(dy) < THRESH) return;                       // 还没到阈值：浏览器自己处理（选字）
        if (Math.abs(dx) > Math.abs(dy)) { armed = false; return; } // 横拖不接管
        dragging = true;
        document.body.classList.add(DRAG_CLASS);
        const sel = window.getSelection();
        if (sel && sel.removeAllRanges) sel.removeAllRanges();
        try { sc.setPointerCapture(e.pointerId); } catch (err) { /* 不支持就靠容器自身事件 */ }
      }

      e.preventDefault();
      sc.scrollTop = startTop - dy;                              // 内容跟着走：下拖＝往回看
    }, { passive: false });

    function onUp(e) {
      if (pid !== null && e.pointerId !== pid) return;
      if (dragging) {
        // 这次拖拽的尾巴上会跟一个 click（正好落在按钮/卡片上就会误触发），吞掉它
        killClick = function (ce) { ce.stopPropagation(); ce.preventDefault(); };
        window.addEventListener('click', killClick, { capture: true, once: true });
        const k = killClick;
        setTimeout(function () { window.removeEventListener('click', k, true); }, 0);
        killClick = null;
      }
      endDrag();
    }

    sc.addEventListener('pointerup', onUp);
    sc.addEventListener('pointercancel', onUp);
    sc.addEventListener('dragstart', function (e) {
      // 拖到图片/链接上时浏览器会起原生拖拽，和滚动打架
      if (dragging) e.preventDefault();
    });
  }

  function boot() {
    containers().forEach(attach);
  }

  if (document.readyState !== 'loading') boot();
  else document.addEventListener('DOMContentLoaded', boot, { once: true });
})();
