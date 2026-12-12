/**
 * TIDE · 黑潮转场（宿主侧接线）
 *
 * 照 novel-memorial-demo 的 demo.js「黑潮转场」整段搬入，只做三处适配：
 *   1. demo 的「纸面」是 #sheet + #stage（左侧说明卡）；本仓没有 #stage，
 *      纸面＝#app（场景+阅读）+ #sheet，见 paperNodes()
 *   2. demo 退出时会强制 openIndex()（幕索引是它的纸面）；本仓 app.js 的 openIndex
 *      是闭包内函数、不导出，也不需要：SET 键就在抽屉标题栏上，进来时抽屉本来就开着
 *   3. demo 的 ensureAnchors() 自己注入 anchors.js；本仓归 anchors/entry.js 管，
 *      这里只接收它传进来的 openFn，不碰加载时序
 *
 * 分工：
 *   anchors/tide-stage.html  转场本体（canvas 水体 + ASCII 浪花），跑在 iframe 里
 *   anchors/tide-host.js     iframe 的建/播放/收水，postMessage 握手
 *   本文件                    涨潮换层、ERROR 空间沉降、退潮显影、兜底收尾
 *   anchors/entry.js         入口键与加载，open 时机在这里 → NM_TIDE_DOCK.enter()
 *   anchors/anchors.js       叠层本体；close() 拆除延时已改为 1600ms（沉降要占这一层）
 *
 * 对外：window.NM_TIDE_DOCK = { enter(openFn, onFail) → bool, exit(), preload() }
 */
(function () {
  'use strict';

  /* 沉降时长与位移：ERROR 空间整块往下沉、淡出，沉完才起退潮 */
  var SINK_MS = 520;
  var SINK_DIST = 34;

  var floodSeq = 0;      // 世代号：预热/回调迟到时直接作废
  var pendingOut = false; // 涨潮进行中被要求退出：等这段涨潮跑完再退
  var active = false;     // 这一次进入是不是真的由潮水起的：没起潮就不该给它演退潮
  var enterTimer = 0;     // 测试版：涨潮超时兜底，8 秒没落定就强制退回

  function layerNode() {
    return document.getElementById('anchorsLayer');
  }

  /** 纸面＝被潮水淹过、再露出来的那一层界面 */
  function paperNodes() {
    var out = [];
    var app = document.getElementById('app');
    var sheet = document.getElementById('sheet');
    if (app) out.push(app);
    if (sheet) out.push(sheet);
    return out;
  }

  /* ---------------- 交班黑底（z 34） ----------------
     切入时水面(canvas, z36)与 #anchorsLayer(z35) 是反向交叉淡化的：
     水从 1 退到 0、叠层从 0 升到 1。两层同时半透的那几十毫秒里底下没有东西接着，
     后方 #sheet 的亮纸就会透出来——那一下"索引跳闪"就是这么来的。
     所以在两者下面垫一层恒不透明的 #171717：任一时刻半透的那层只会露出它，
     纸面永远被完全遮住，而叠层内容的浮现仍然可见（它在这块黑上面）。 */
  var tideBackdropEl = null;
  var tideBackdropTimer = 0;
  function tideBackdropShow() {
    if (!tideBackdropEl || !tideBackdropEl.isConnected) {
      tideBackdropEl = document.createElement('div');
      tideBackdropEl.id = 'tideBackdrop';
      tideBackdropEl.style.cssText =
        'position:fixed;inset:0;z-index:34;background:#171717;pointer-events:none;opacity:1;';
      document.body.appendChild(tideBackdropEl);
    }
    tideBackdropEl.style.display = 'block';
    clearTimeout(tideBackdropTimer);
    // 兜底：转场被打断（取消、异常、onDone 没回来）时别把黑底永远留在屏上
    tideBackdropTimer = setTimeout(function () { tideBackdropHide(); }, 3000);
  }
  function tideBackdropHide() {
    clearTimeout(tideBackdropTimer);
    tideBackdropTimer = 0;
    if (!tideBackdropEl) return;
    tideBackdropEl.style.display = 'none';
  }
  /** 撤黑底前先确认叠层真的不透明：预建慢的那条路径下，handoff 走完时叠层可能还在淡入，
      这时候撤掉黑底就等于把纸面露出来。最多等 400ms，超时按已就绪处理。 */
  function tideBackdropRelease() {
    var l = layerNode();
    var t0 = performance.now();
    (function poll() {
      var op = 1;
      if (l) op = parseFloat(getComputedStyle(l).opacity);
      if (!l || op >= 0.995 || performance.now() - t0 > 400) { tideBackdropHide(); return; }
      requestAnimationFrame(poll);
    })();
  }

  /** 把叠层撤掉：水盖着的时候直接归零（更安全）；
      没有水（兜底路径）时用 200ms 逐帧淡出，免得硬切 */
  function dropLayer(layer, smooth) {
    if (!layer) return;
    layer.style.pointerEvents = 'none';
    if (!smooth) {
      layer.style.opacity = '0';
      return;
    }
    var t0 = performance.now();
    var from = parseFloat(getComputedStyle(layer).opacity) || 0;
    (function step(now) {
      var k = Math.min(1, (now - t0) / 200);
      layer.style.opacity = String(from * (1 - k));
      if (k < 1) requestAnimationFrame(step);
    })(t0);
  }

  /* ---------------- v4：沉降发生在 ERROR 空间，不在幕索引 ----------------
     ERROR 空间（存档界面）整体沉降并淡出，淡出结束之后才起潮水的退场特效。
     幕索引不再做沉降/浮出：它就是被水淹过、再露出来的那张纸。 */
  /** ERROR 空间整体沉降淡出（整块一起沉，不是只沉内容）；走完调 done */
  function sinkErrorSpace(layer, done) {
    if (!layer) {
      if (done) done();
      return;
    }
    /* 关键：anchors.js 摘掉 .open 的那一瞬间，CSS 的 :not(.open){opacity:0} 会立刻生效，
       而 rAF 的第一帧要下一帧才跑到——中间那一帧整层是透明的，看起来就是"啪"地黑一下。
       所以这里先同步把它顶回不透明，再开始逐帧沉。 */
    layer.style.transition = 'none';
    layer.style.opacity = '1';
    layer.style.transform = 'translate3d(0,0,0)';

    var t0 = performance.now();
    (function step(now) {
      var k = Math.min(1, (now - t0) / SINK_MS);
      var e = 1 - Math.pow(1 - k, 3);          // easeOutCubic：起步快，落定稳
      layer.style.opacity = String(1 - e);
      layer.style.transform = 'translate3d(0,' + (SINK_DIST * e).toFixed(2) + 'px,0)'; // 只下沉，不缩放
      if (k < 1) requestAnimationFrame(step);
      else if (done) done();
    })(t0);
  }

  /** 退潮显影：水退到哪，纸面亮到哪。h 跟着 onHandoff 走，不做位移，只做不透明度 ——
      这样水里那些字始终在一张没亮的纸上面，不会出现"纸面已经出来、字还在满屏飘"。 */
  function revealPaper(h) {
    var k = Math.max(0, Math.min(1, Number(h) || 0));
    paperNodes().forEach(function (n) {
      n.style.opacity = String(k);
    });
  }

  /** 退出收尾：把纸面上被写过的 inline 全部撤掉，交回 CSS。
      正常走 onDone、异常走兜底定时器，两条路都落到这里。 */
  function restorePaperAfterExit() {
    var sheet = document.getElementById('sheet');
    if (sheet) {
      sheet.classList.remove('tide-no-anim', 'tide-rising', 'tide-anim-off', 'tide-settling');
      sheet.style.opacity = '';
      sheet.style.transform = '';
    }
    var app = document.getElementById('app');
    if (app) {
      app.classList.remove('tide-anim-off');
      app.style.opacity = '';
      app.style.transform = '';
    }
  }

  /** 涨潮前先把叠层建好、冻在 0 透明度：
      涨潮是从屏幕底部涨上来的，冻着的层被水盖着看不见；等满潮换层时
      只需要把 opacity 同步拉到 1，就不会出现"水底停画、界面还没不透明"的那一下闪。
      seq 是这一次进入的世代号：预热迟到（用户已经按 Esc 退出）时直接作废，
      否则会把界面打开却冻在 0 透明——看不见、却处于已打开状态。 */
  function warmLayer(seq, openFn) {
    return Promise.resolve()
      .then(function () { return openFn(); })
      .then(function () {
        if (seq !== floodSeq) return;
        var l = layerNode();
        if (l) {
          l.style.transition = 'none';
          l.style.opacity = '0';
          l.style.pointerEvents = 'none';
        }
        // 等内部 iframe 至少完成首帧加载，避免满潮掀开水幕时看到未渲染的空壳
        var fr = l && l.querySelector('iframe');
        if (!fr || !fr.contentDocument || fr.contentDocument.readyState === 'complete') return;
        return new Promise(function (resolve) {
          fr.addEventListener('load', resolve, { once: true });
          setTimeout(resolve, 350); // 最多等 350ms 兜底
        });
      });
  }

  function startFlood(seq, warm) {
    function revealLayerSmooth() {
      var l = layerNode();
      if (!l) return false;
      // 先以 0 透明度开启指针并准备过渡，再在下一帧平滑浮现（140ms），避免硬跳出
      // 注意：#anchorsLayer 的样式表规则里 transition:none 带 !important，普通 inline 盖不过，
      // 必须写成 inline !important，否则这段淡入会被吃掉、可见结果仍是硬跳
      l.style.setProperty('transition', 'none', 'important');
      l.style.opacity = '0';
      l.style.pointerEvents = '';
      void l.offsetWidth;
      l.style.setProperty('transition', 'opacity .14s ease-out', 'important');
      l.style.opacity = '1';
      return true;
    }

    return window.NM_TIDE_HOST && window.NM_TIDE_HOST.play('in', {
      onCover: function () {
        // 满潮换层：界面以实底出现（与水面同色）
        if (seq !== floodSeq) return;
        // 交叉淡化开始之前就把黑底铺上：水面此刻还是不透明的，垫在下面完全看不出来
        tideBackdropShow();
        Promise.resolve(warm).then(function () {
          if (seq !== floodSeq) return;
          revealLayerSmooth();
        });
      },
      onFlood: function () {
        /* v4：涨潮不动纸面——幕索引原位被水淹没就行，
           沉降留给退出时的 ERROR 空间（见 sinkErrorSpace）。 */
      },
      onHandoff: function () {
        /* 没有字符版界面要消散：界面已是实底，保持不透明即可 */
      },
      onDone: function () {
        clearTimeout(enterTimer); // 测试版：落定了，超时兜底作废
        // 交回 .open 的 CSS（opacity 1）——别留 inline 把之后的收尾顶死
        var l = layerNode();
        if (l) {
          l.style.transition = '';
          l.style.opacity = '';
        }
        // 叠层确认不透明之后再撤黑底（见 tideBackdropRelease）
        tideBackdropRelease();
        // 涨潮期间被要求退出（play 因 busy 排了队）：等它跑完再退，别让纸面卡在沉底
        if (pendingOut) {
          pendingOut = false;
          exit();
        }
      }
    });
  }

  /**
   * 进入存档界面（涨潮 → 满潮换层）
   * @param {Function} openFn 打开叠层，返回 Promise（本仓是 window.ANCHORS.open）
   * @param {Function} [onFail] 打开失败时的提示回调（由 entry.js 给，保持它的失败提示）
   * @returns {boolean} 是否由本模块接手
   */
  function enter(openFn, onFail) {
    var seq = ++floodSeq;
    clearTimeout(enterTimer);
    // 测试版：涨潮 8 秒没落定就是转场挂了——强制退回纸面再报错，不闷死在水底
    enterTimer = setTimeout(function () {
      if (seq !== floodSeq) return;
      try { if (active) exit(); } catch (e) {}
      if (onFail) { try { onFail(new Error('转场超时')); } catch (e) {} }
    }, 8000);
    var warm = new Promise(function (resolve) { setTimeout(resolve, 80); })
      .then(function () {
        if (seq !== floodSeq) return;
        return warmLayer(seq, openFn);
      })
      .catch(function (err) {
        clearTimeout(enterTimer);
        // 测试版：叠层没建起来就别让水盖着——退潮回纸面，再报失败，不闷死在水底
        try { if (seq === floodSeq && active) exit(); } catch (e) {}
        if (onFail) onFail(err);
        else console.error('[tide] 存档层预建失败', err);
      });
    if (startFlood(seq, warm)) {
      active = true;
      return true;
    }
    active = false;
    clearTimeout(enterTimer); // 测试版：没起潮就不用超时兜底

    // 转场没接上（被禁用、正忙、脚本没加载）：直接开，不留白屏
    warm.then(function () {
      if (seq !== floodSeq) return;
      var l = layerNode();
      if (l && l.style.opacity === '0') {
        l.style.transition = '';
        l.style.opacity = '';
        l.style.pointerEvents = '';
      }
    });
    return true;
  }

  function exit() {
    clearTimeout(enterTimer); // 测试版：退出了，超时兜底作废
    /* 这一次进入不是潮水起的（转场没接上，走了直开）：层照旧由 anchors.js 关，
       不要在纸面上凭空演一遍退潮 */
    if (!active) return;
    active = false;
    floodSeq++; // 作废还没完成的预热：这次进入已经结束了
    var layer = layerNode();
    var settled = false;
    var fallbackTimer = 0;

    /* 唯一出口：拆黑底、清残留、把退出期间写过的 inline 全部撤掉。
       正常由 onDone 调；沉降卡住或转场没回报时，兜底定时器也调它。 */
    function finishOnce(fromTimeout) {
      if (settled) return;
      settled = true;
      clearTimeout(fallbackTimer);
      tideBackdropHide(); // 退出收尾：黑底必须先撤，否则会盖住退潮与幕索引
      dropLayer(layer, false);
      if (layer) {
        layer.style.transform = '';
        layer.style.transformOrigin = '';
      }
      if (fromTimeout && window.NM_TIDE_HOST && window.NM_TIDE_HOST.hide) {
        window.NM_TIDE_HOST.hide(); // 兜底时顺手把还挂着的水收掉
      }
      restorePaperAfterExit();
      // 测试版：退潮落定后焦点回到页面，别留在叠层/抽屉里吃手势
      try { var fa = document.activeElement; if (fa && fa !== document.body && fa.blur) fa.blur(); } catch (e) {}
      // 测试版：同上，抖一下合成层防手指失灵
      setTimeout(function () {
        try {
          var fr = document.getElementById('read');
          fr.style.transform = 'translateZ(0)'; void fr.offsetHeight; fr.style.transform = '';
        } catch (e) {}
      }, 500);
    }

    // 防卡黑屏：沉降 520 + 显形 320 + 退潮 700 + 收水 720 + 余量，3.4s 内一定回到纸面
    fallbackTimer = setTimeout(function () { finishOnce(true); }, 3400);

    /* 沉降这一拍把页面上的实体一起隐掉（整页 #app + 抽屉 #sheet）：
       露出的就是 body 自己的 --night 深底，也就是"黑色铺满"的底色，不用另建一层。
       等水显形完成（下面那个定时器）再放回来，那时水是不透明的，看不见切换。 */
    paperNodes().forEach(function (n) {
      if (!n) return;
      n.classList.add('tide-anim-off');
      n.style.opacity = '0';
    });

    /* ③④⑤：水显形 → 退潮 → 出现纸面 */
    function startTideOut() {
      if (settled) return;
      var started = window.NM_TIDE_HOST && window.NM_TIDE_HOST.play('out', {
        onCover: function () {
          /* 这里不能撤层：水面此时才开始从 0 显形，底下还得靠这一层的黑底撑住，
             撤早一步就会露出纸面。撤层放到显形完成之后（见下面的定时器）。 */
        },
        onHandoff: function (h) {
          /* 纸面跟着水位走：水退到哪，页面就亮到哪 */
          revealPaper(h);
        },
        onDone: function () {
          finishOnce(false);
        }
      });
      if (!started) {
        // 涨潮还在跑（busy）：先复位，等 onDone 再把退潮接上
        if (window.NM_TIDE_HOST && window.NM_TIDE_HOST.busy) pendingOut = true;
        finishOnce(true);
        return;
      }
      /* 这一步现在只撤黑底（dropLayer）：纸面的显影已经在 p=0.10 那一拍、
         水满盖且不透明时由 revealPaper 完成，所以这里撤层不会露出任何"还没亮的地方"。 */
      setTimeout(function () {
        if (settled) return;
        dropLayer(layer, false);
        /* 只撤黑底。这里既不要归位 opacity，也不要摘掉 tide-anim-off：
           opacity 由 revealPaper 按水位逐帧直写；一旦放回 CSS 过渡，
           每帧写入都会变成"追一个 450ms 的目标"，水退完了纸面才追亮，又是跳闪。 */
      }, 420);
    }

    /* ①②：点「重返」→ ERROR 内容沉下去，层黑底铺满整屏 → 沉完接 ③④⑤ */
    sinkErrorSpace(layer, startTideOut);
  }

  /* 叠层自己关掉时（重返键 / Esc / 读档成功）统一转成退潮 */
  document.addEventListener('nm:anchors-close', function () {
    exit();
  });

  /* 预热：转场覆盖层提前建好，满潮换层时才不会现场起 iframe */
  window.addEventListener('load', function () {
    if (window.NM_TIDE_HOST) window.NM_TIDE_HOST.preload();
  });

  window.NM_TIDE_DOCK = {
    enter: enter,
    exit: exit,
    preload: function () {
      if (window.NM_TIDE_HOST) window.NM_TIDE_HOST.preload();
    }
  };
})();
