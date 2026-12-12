/**
 * ANCHORS · 记忆锚点（存档界面）叠层
 *
 * 职责：叠层的创建 / 打开 / 关闭 / 销毁。
 *   入口按钮、加载时序、失败重试都不在这里 —— 见 anchors/entry.js。
 *
 * 自包含：不依赖 index.html 里任何节点。
 *   - 叠层 DOM 由 open() 现建，close() 连节点一起拆掉（低频功能不占主文档、不留常驻节点）
 *   - 自己的样式 anchors.css 在脚本求值时就发起加载（悬停预加载会顺带预热），open() 只等它就绪
 *   - 内容 anchors/memory-anchors.html 是 output/memory-anchors-ascii-汇总.html 的副本：
 *     只换了「记录 / 回溯 / 重返」三处按钮文案，并给「重返」接了一行 postMessage，视觉脚本原样未动
 *
 * 依赖方向：只对外暴露 window.ANCHORS = { open, close, isOpen }。
 *   - close() 不碰入口按钮（那是 entry.js 的节点），改为派发 nm:anchors-close，焦点归属方自己收尾
 *   - 退出只有一条路：成品页里的「重返」（子页发消息回来，本模块关）
 *   - 叠层内的点击 stopPropagation，避免被主程序当成「点抽屉外面」
 *
 * 契约：由 anchors/entry.js 按需注入（首屏不加载）；open() 返回 Promise，失败由调用方提示。
 */
(function () {
  'use strict';

  const PAGE_SRC = 'anchors/memory-anchors.html?v=20261215';
  const CSS_HREF = 'anchors/anchors.css?v=20261126';
  const SLOTS_SRC = 'anchors/slots.js';
  const LAYER_ID = 'anchorsLayer';

  let openState = false;
  let layer = null; // 只有打开期间存在；关闭后置空
  let frame = null; // 叠层里那一帧，用来认「重返」发回来的消息

  /* 数据层：与主程序解耦的存档专用文件，打开叠层时才请求；失败不阻止界面打开 */
  let slotsReady = null;
  function ensureSlots() {
    if (window.SLOTS) return Promise.resolve(window.SLOTS);
    if (slotsReady) return slotsReady;
    slotsReady = new Promise(function (resolve, reject) {
      const s = document.createElement('script');
      s.src = SLOTS_SRC;
      s.async = true;
      s.setAttribute('data-slots-js', '');
      s.addEventListener(
        'load',
        function () {
          if (window.SLOTS) resolve(window.SLOTS);
          else reject(new Error('slots.js 未注册 window.SLOTS'));
        },
        { once: true }
      );
      s.addEventListener('error', function () { reject(new Error('slots.js 加载失败')); }, { once: true });
      document.head.appendChild(s);
    });
    return slotsReady;
  }

  /* ---------------- 与叠层里的成品页通讯 ----------------
     file:// 下父子不同源，父页摸不到子页 DOM，只有 postMessage 这条路。
     协议：
       子 → 父  nm:anchors-ready / nm:anchors-save {slot} / nm:anchors-load {slot}
                / nm:anchors-delete {slot} / nm:anchors-confirm / nm:anchors-key
                / nm:anchors-tap（点小电视弹出确认条的那一下）/ nm:anchors-cancel（确认条上的「取消」）
                / nm:anchors-close
       父 → 子  nm:anchors-data {schema,v,n,slots,now} / nm:anchors-result {action,slot,ok,reason,slots}
     主程序的读写全部经过 window.NM_SAVE，本模块不碰 S，也不碰剧情。
     nm:anchors-confirm（确认键）与 nm:anchors-key（记录 / 回溯 / 重返三个按钮，以及删除失败时的回落）
     各是一声按键音；nm:anchors-cancel（确认条上的「取消」）与 nm:anchors-tap（点小电视弹出确认条）
     各是另一枚金属按键；删除成功另走 nm:anchors-delete-ok（见 doDelete 的 deleteFeedback）：
     本模块不播，各转成同名 DOM 事件交给 anchors/audio.js（与 nm:anchors-open / nm:anchors-close 同一套分工）。 */

  function tableNow() {
    return window.SLOTS ? window.SLOTS.load() : null;
  }

  /* 摘要文字由父页算好再发：子页没有章节索引，只知道槽号和幕 id。
     结构固定三段，顺序不可换：时间 / 地点 / 幕标题，缺一段就用中性占位。
     保存时间只登记在存档数据里（slot.t），不显示；死亡/终章标记另起一行。 */
  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function timeText(t) {
    const d = new Date(Number(t) || 0);
    if (!d || isNaN(d.getTime())) return '';
    return (
      d.getFullYear() + '/' + pad2(d.getMonth() + 1) + '/' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
    );
  }

  const SUMMARY_DASH = '—';

  function seg(v) {
    const s = String(v == null ? '' : v).trim();
    return s || SUMMARY_DASH;
  }

  function summaryOf(slot) {
    const api = window.NM_SAVE;
    const d = api && typeof api.describe === 'function' ? api.describe(slot) : null;
    const lines = [
      seg(d && d.day),   // 第一段：时间
      seg(d && d.place), // 第二段：地点
      seg(d && d.title)  // 第三段：幕标题
    ];
    let tail = '';
    if (slot.end === 'dead') tail = '死亡停点';
    else if (slot.end === 'end') tail = '终章';
    if (tail) {
      lines.push('');
      lines.push(tail);
    }
    return lines.join('\n');
  }

  function summariesOf(table) {
    return table.slots.map(function (slot) {
      if (!slot || !slot.at) return '无存档';
      return summaryOf(slot);
    });
  }

  function postData() {
    if (!frame || !frame.contentWindow) return;
    const table = tableNow();
    if (!table) return; // 数据层没起来：子页停在「未连接」，不发半截数据
    frame.contentWindow.postMessage(
      {
        type: 'nm:anchors-data',
        schema: table.schema,
        v: table.v,
        n: table.n,
        now: Date.now(),
        slots: table.slots,
        summaries: summariesOf(table)
      },
      '*'
    );
  }

  function postResult(action, slot, ok, reason) {
    if (!frame || !frame.contentWindow) return;
    const table = tableNow();
    frame.contentWindow.postMessage(
      {
        type: 'nm:anchors-result',
        action: action,
        slot: slot,
        ok: !!ok,
        reason: reason || '',
        slots: table ? table.slots : [],
        summaries: table ? summariesOf(table) : []
      },
      '*'
    );
  }

  function doSave(slotId) {
    const api = window.NM_SAVE;
    if (!api || !window.SLOTS) return postResult('save', slotId, false, 'write');
    const ctx = api.ctx();
    const ok = window.SLOTS.save(slotId, api.snapshot(slotId), { v: ctx.v, n: ctx.n });
    postResult('save', slotId, ok, ok ? '' : 'write');
  }

  function doLoad(slotId) {
    const api = window.NM_SAVE;
    if (!api || !window.SLOTS) return postResult('load', slotId, false, 'corrupt');
    const table = window.SLOTS.load();
    const ctx = api.ctx();
    if (table.schema !== window.SLOTS.SCHEMA) return postResult('load', slotId, false, 'schema');
    if (table.v !== ctx.v || table.n !== ctx.n) return postResult('load', slotId, false, 'version');
    const slot = table.slots[slotId - 1];
    if (!slot || !slot.at) return postResult('load', slotId, false, 'empty');
    if (slot.id !== slotId) return postResult('load', slotId, false, 'corrupt');
    const chk = window.SLOTS.validate(slot, ctx);
    if (!chk.ok) return postResult('load', slotId, false, chk.reason || 'corrupt');
    const res = api.restore(slot);
    if (!res || !res.ok) return postResult('load', slotId, false, (res && res.reason) || 'corrupt');
    postResult('load', slotId, true, '');
    close(); // 启封完成：退回游戏；焦点由 entry.js 在 nm:anchors-close 里收回
  }

  /* 删除存档：只动存储层，不动阅读进度；结果照发 nm:anchors-result，子页据此刷新摘要与空槽画面。
     删除这一条的声音是「先判定再出声」：点下删除键不出声，等结果——
     成功响 anchors-delete.mp3（nm:anchors-delete-ok），失败回落到按键音（nm:anchors-key）。
     两条都在这里派发，所以永远不会叠在一起响。 */
  function deleteFeedback(ok) {
    document.dispatchEvent(new CustomEvent(ok ? 'nm:anchors-delete-ok' : 'nm:anchors-key'));
  }

  function doDelete(slotId) {
    if (!window.SLOTS) {
      deleteFeedback(false);
      return postResult('delete', slotId, false, 'corrupt');
    }
    const table = window.SLOTS.load();
    const slot = table.slots[slotId - 1];
    if (!slot || !slot.at) {
      deleteFeedback(false); // 空槽：回落到旧按键音
      return postResult('delete', slotId, false, 'empty');
    }
    const ok = window.SLOTS.remove(slotId);
    deleteFeedback(ok);
    postResult('delete', slotId, ok, ok ? '' : 'write');
  }

  /* 样式：脚本一求值就开始加载，悬停预加载时顺带热好；open() 只等它，不重复插 link */
  const cssReady = (function () {
    if (document.querySelector('link[data-anchors-css]')) return Promise.resolve();
    return new Promise(function (resolve) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = CSS_HREF;
      link.setAttribute('data-anchors-css', '');
      // 样式拿不到也放行：叠层退化成一块黑底，总比点不动强
      link.addEventListener('load', resolve, { once: true });
      link.addEventListener('error', resolve, { once: true });
      document.head.appendChild(link);
    });
  })();

  function build() {
    layer = document.createElement('div');
    layer.id = LAYER_ID;
    layer.setAttribute('role', 'dialog');
    layer.setAttribute('aria-modal', 'true');
    layer.setAttribute('aria-label', '记忆锚点');
    layer.setAttribute('aria-hidden', 'true');

    frame = document.createElement('iframe');
    frame.className = 'anchors-frame';
    frame.title = '记忆锚点 · 存档';
    frame.src = PAGE_SRC; // 只有真的要打开时才请求成品页
    // 子页就绪后先发一次数据；子页也会主动发 ready，两条路都能成
    frame.addEventListener('load', postData);

    /* 叠层自己消化点击：否则点它会被主程序当成「点抽屉外面」而顺手关掉抽屉 */
    layer.addEventListener('click', function (e) {
      e.stopPropagation();
    });

    layer.appendChild(frame);
    document.body.appendChild(layer);
  }

  function open() {
    if (openState) return Promise.resolve();
    try { if (window.__tlog) window.__tlog('anchors:open'); } catch (e) {}
    // 数据层一起等：样式拿不到能退化成黑底，数据层拿不到就只提示、不发空表
    return Promise.all([cssReady, ensureSlots().catch(function () { return null; })]).then(function () {
      if (openState) return undefined; // 等待期间被别处打开/关闭过，以最新状态为准
      build();
      openState = true;
      layer.setAttribute('aria-hidden', 'false');
      // 下一帧再上 .open，0 → 1 的过渡才真的跑
      requestAnimationFrame(function () {
        if (!layer) return;
        layer.classList.add('open');
        // 声音那边（anchors/audio.js）只认事件：起海豚、开始压低背景
        document.dispatchEvent(new CustomEvent('nm:anchors-open'));
      });
      return undefined;
    });
  }

  function close() {
    if (!openState || !layer) return;
    try { if (window.__tlog) window.__tlog('anchors:close'); } catch (e) {}
    openState = false;
    const dying = layer;
    layer = null;
    frame = null;
    dying.classList.remove('open');
    dying.setAttribute('aria-hidden', 'true');
    // 等退场动画走完再拆节点（沉降 520 + 水显形 320，宿主要在显形后才撤这一层）；
    // 期间再打开会新建一层，这里只拆自己那一层
    setTimeout(function () {
      if (dying.parentNode) dying.parentNode.removeChild(dying);
    }, 1600);
    document.dispatchEvent(new CustomEvent('nm:anchors-close'));
  }

  function isOpen() {
    return openState;
  }

  /* 成品页里的「重返」＝退出界面：子页只发一条消息，怎么关由本模块决定。
     file:// 下父子不同源、父页摸不到子页 DOM，所以走 postMessage 而不是直接调函数。
     同一条通道上还承载存档读写请求（ready / save / load），结果一律回 nm:anchors-result。 */
  window.addEventListener('message', function (e) {
    if (!openState || !frame) return;
    const data = e.data;
    if (!data || typeof data !== 'object') return;
    if (e.source && e.source !== frame.contentWindow) return; // 只认叠层里这一帧

    switch (data.type) {
      case 'nm:anchors-close':
        close();
        return;
      case 'nm:anchors-ready':
        postData();
        return;
      case 'nm:anchors-save':
        if (Number.isInteger(data.slot)) doSave(data.slot);
        return;
      case 'nm:anchors-load':
        if (Number.isInteger(data.slot)) doLoad(data.slot);
        return;
      case 'nm:anchors-delete':
        if (Number.isInteger(data.slot)) doDelete(data.slot);
        return;
      case 'nm:anchors-confirm':
        /* 确认键音：这里只转发事件，播不播、多大声在 anchors/audio.js 里定 */
        document.dispatchEvent(new CustomEvent('nm:anchors-confirm'));
        return;
      case 'nm:anchors-tap':
        /* 小电视按动音（轻按开关那一枚）：点机器真的弹出确认条时子页才发这一条，同样只转发 */
        document.dispatchEvent(new CustomEvent('nm:anchors-tap'));
        return;
      case 'nm:anchors-cancel':
        /* 取消键音（与馆藏室状态卡同一枚金属按键）：点确认条上的「取消」才发，同样只转发 */
        document.dispatchEvent(new CustomEvent('nm:anchors-cancel'));
        return;
      case 'nm:anchors-key':
        /* 按键音（记录 / 回溯 / 重返 / 删除文档）：同上，只转发 */
        document.dispatchEvent(new CustomEvent('nm:anchors-key'));
        return;
      default:
    }
  });


  window.ANCHORS = { open, close, isOpen };
})();
