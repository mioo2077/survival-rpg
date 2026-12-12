/**
 * ANCHORS · 存档界面的声音（薄壳：只接线，声音本体在 js/audio.js）
 *
 * 本文件原来装着整套声音实现，现已原样搬到 js/audio.js（AUDIO.anchors.*）：
 *   1. 海豚音效：进入先等一轮随机 8–14 秒再播，每次播完再随机等 8–14 秒；退出立刻停。
 *   2. 背景压低：进入后 12 秒缓降到 30%，退出等 5 秒再 2 秒回升（AUDIO.duck / AUDIO.unduck）。
 *   3. 五枚键音（确认 / 按键 / 小电视 / 删除 / 取消），各一个素材、各一个实例。
 *
 * 留在这里的只有两类东西：
 *   · DOM 事件绑定：nm:anchors-open / -close / -confirm / -key / -tap / -delete-ok / -cancel，
 *     以及入口键 #bAnchor 的预热监听——它们是「什么时候响」的业务接线，事件来源见 anchors/anchors.js。
 *   · window.ANCHORS_AUDIO：对外只读状态与 setMuted 出口，读数改为从 AUDIO 取。
 *
 * 生命周期事件来自 anchors/anchors.js：nm:anchors-open / nm:anchors-close。
 * 与叠层同生同灭的是声音状态，本文件常驻，只挂监听。
 *
 * 静音：遵守 AUDIO.isMuted()，静音时不播，循环照排（解静音后下一轮自然出声）。
 *   另供 setMuted(muted)：iOS 无视 volume，静音时在播的海豚音必须 pause 才停得住
 *  （记位但不清排队、不自动补播，循环照排不断）。
 */
(function () {
  'use strict';

  function audio() {
    return window.AUDIO;
  }

  /* ---------------- DOM 事件 → AUDIO ---------------- */
  document.addEventListener('nm:anchors-open', function () { audio().anchors.start(); });
  document.addEventListener('nm:anchors-close', function () { audio().anchors.stop(); });
  /* 确认键音：子页点「确认」→ anchors.js 转发成这个事件 → 这里放声 */
  document.addEventListener('nm:anchors-confirm', function () { audio().anchors.confirm(); });
  /* 按键音：子页点「记录 / 回溯 / 重返」→ anchors.js 转发成这个事件 → 这里放声。
     删除失败时父页也派这个事件（旧音效回落），所以删除键那一支不需要在这之外再响一次。 */
  document.addEventListener('nm:anchors-key', function () { audio().anchors.key(); });
  /* 小电视按动音：子页点机器、确认条真的弹出来才发这条 → anchors.js 转发成同名事件 → 这里放声。
     金属点击那一枚（与馆藏室三张状态卡同素材），不是「确认」键那一声。 */
  document.addEventListener('nm:anchors-tap', function () { audio().anchors.tap(); });
  /* 删除成功：父页判完 ok 才派发，与按键音互斥，永远不会两声叠在一起 */
  document.addEventListener('nm:anchors-delete-ok', function () { audio().anchors.deleteOk(); });
  /* 取消键：子页点确认条上的「取消」→ anchors.js 转发成这个事件 → 这里放声。
     与馆藏室三张状态卡同一枚金属按键，Esc 收条不响（那一支不发事件）。 */
  document.addEventListener('nm:anchors-cancel', function () { audio().anchors.cancel(); });

  /* 入口悬停 / 聚焦时先把素材拉起来，点击那一下不至于等下载（与 entry.js 预热模块同一套做法） */
  const entry = document.getElementById('bAnchor');
  if (entry) {
    entry.addEventListener('pointerenter', function () { audio().anchors.ensureDolphin(); }, { once: true });
    entry.addEventListener('focus', function () { audio().anchors.ensureDolphin(); }, { once: true });
  }

  /** 只读状态，供实机核对：created 恒为 1、timers 不会同时多于 1 个（读数全部来自 AUDIO） */
  window.ANCHORS_AUDIO = {
    start: function () { audio().anchors.start(); },
    stop: function () { audio().anchors.stop(); },
    setMuted: function (muted) { audio().anchors.setMuted(muted); },
    state: function () {
      return audio().anchors.state();
    }
  };
})();
