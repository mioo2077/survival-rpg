/**
 * 阅读主流程
 *
 * 设计约束：
 *  - 剧情去向只由选项的 goto 决定；骰子完全不参与。
 *  - 选项出现时骰子滚一次（纯演出），骰子不可点击。
 *  - fx 只影响「选定后追加的叙述块」的视觉样式，与骰子互不读取。
 *  - 跳过状态由 next 链推导，代码里不出现任何具体 chapter id 判断。
 *  - 依据为结构化三态，canon 可跳转到档案里的作者原话。
 *  - 死亡演出与结算在 js/death.js（window.DEATH），本文件只留调用点与 init 注入。
 *  - 阅读区（阅读流/折叠/选项/跳过/终局/存档重放）在 js/text.js（window.TEXT），
 *    本文件只留调用点、左栏同步 syncPlace 与 init 注入。
 */
(function () {
  'use strict';

  /* ===== 素材接口：填路径即替换，留空用内置占位 ===== */
  const ASSETS = {
    scene: { sky: '', far: '', mid: '', near: '' }, // 四层同尺寸，避开四周 5% 安全区
    pins: { icon: '', byId: {} },                    // byId 优先，如 {m1:'公司.png'}
    die: { shared: {}, a: {}, b: {} },               // 双骰骰面：shared 共用，a/b 单独覆盖
    paper: '',                                       // 纸张纹理（会整体替换噪声底）
    ornament: '',                                    // 幕标题下的装饰图
    /* 小队标签：src=图片，w/h=图片像素尺寸，tilt=名字跟随标签的倾斜角（度，只转文字，不动图片），
       tail=实心尾端到图片右边的距离，cx/cy=名字在图片里的中心位置。
       注意：src 走 CSS 变量 --img 消费，相对路径按 css/style.css 解析，所以要写成 ../assets/…。
       第 1 个（「你」）用 leader，第 2 个用 second，第 3 个及以后都用 other */
    squadTags: {
      leader: { src: '../assets/ui/tag-leader.png', w: 643, h: 150, tilt: -2.7, tail: 82, cx: 342, cy: 72 },
      second: { src: '../assets/ui/tag-second.png', w: 517, h: 175, tilt: 7, tail: 90.1, cx: 254.9, cy: 87.5 },
      other: { src: '../assets/ui/tag-other.png', w: 512, h: 125, tilt: 1, tail: 83, cx: 256, cy: 63 }
    }
  };

  const $ = (s) => document.querySelector(s);
  const flow = $('#flow');
  const read = $('#read');

  const S = {
    index: null,
    chapters: new Map(),
    order: [],
    nodes: [],
    archive: null,
    bridge: null,
    deaths: null,
    read: new Set(),
    skipped: new Set(),
    appended: new Set(),
    node: null,
    finished: false,
    endKind: null,
    waiting: false,
    runMax: 0,      // 本次抵达的最远幕（只增不减）
    farthest: 0,    // 历史最远幕（只在死亡结算时更新）
    archived: null, // 已归档条目 id（永久，回档不回退）
    scenes: null,   // 场景/天气静态配置（data/<dataset>/scenes.json，可缺省）
    floorRows: null // floorId → 幕号 的排序表
  };

  /* ---------------- 启动初始化日志 ---------------- */

  const BOOT_MIN_STEP = 380; // 每步最短时长（审计 P2：移动端压短空等，真实 IO 仍按实测走）
  const BOOT_TAIL = 220;     // 最后一条停留多久
  const BOOT_DECODE_MS = 360; // 每行字幕的乱码解码时长（linear，逐位锁定）
  const BOOT_STEPS = 5;       // 与 boot() 里 bootStep 的调用数一致，加载条按它分格
  let bootStarted = 0;
  let lastStepMs = BOOT_MIN_STEP; // 上一步的实测耗时，用作本步条走完一格的时间

  /** 某一步开始时调用：条朝这一步的刻度匀速走过去，下一步接着走，中间不停 */
  function bootProgress() {
    bootStarted += 1;
    const bar = document.getElementById('bootBar');
    if (!bar) return;
    bar.style.transitionDuration = lastStepMs + 'ms';
    bar.style.transform = 'scaleX(' + bootStarted / BOOT_STEPS + ')';
  }

  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

  function scrollBootLog() {
    const track = document.getElementById('bootLog');
    if (!track || !track.firstElementChild) return;
    const h = track.firstElementChild.offsetHeight || 0;
    // 只露一行，新阶段从下方顶上来
    track.style.transform = 'translateY(' + -(track.children.length - 1) * h + 'px)';
  }

  function bootRow(label) {
    const track = document.getElementById('bootLog');
    if (!track) return null;
    const row = document.createElement('div');
    row.className = 'word pending';
    row.textContent = label;   // 前缀在 index.html 里，只有动态区参与乱码
    track.appendChild(row);
    // 不在这里滚动：滚到这一条要等上一行的解码结束，见 bootStep
    return row;
  }

  function settleBootLog(row, ok) {
    if (!row) return;
    row.classList.remove('pending');   // 停住这一条，随后滚到下一格
    row.classList.toggle('fail', !ok);
    if (!ok) row.textContent = row.textContent + ' 失败';
  }

  let bootPfxDecoded = false;

  /** 一行字幕的乱码解码；第一条连前缀「准备中...」一起从左向右解，之后前缀不参与 */
  function decodeBootRow(row) {
    if (!row) return Promise.resolve();
    if (!window.FX || typeof window.FX.scramble !== 'function') return Promise.resolve();
    const pfx = bootPfxDecoded ? null : document.querySelector('#boot .pfx');
    bootPfxDecoded = true;
    return window.FX.scramble(pfx ? [pfx, row] : row, BOOT_DECODE_MS);
  }

  /** 一步 = 一条字幕解码 + 一段真实工作；上一步解码完才滚到这一条 */
  async function bootStep(label, fn) {
    const row = bootRow(label);
    const t0 = performance.now();
    scrollBootLog();            // 上一步已解码结束，把这一条顶上来
    bootProgress();             // 本步一开始条就朝这一步的刻度走，不停在上一格
    await decodeBootRow(row);   // 先解码完：真实工作里的同步重活不会打断逐位锁定
    try {
      await fn();
    } catch (e) {
      settleBootLog(row, false);
      throw e;
    }
    const rest = BOOT_MIN_STEP - (performance.now() - t0);
    if (rest > 0) await sleepMs(rest);
    settleBootLog(row, true);
    lastStepMs = performance.now() - t0;
  }

  async function finishBoot() {
    await sleepMs(BOOT_TAIL);
    const el = document.getElementById('boot');
    if (!el) return;
    const enterBtn = document.getElementById('bootEnter');
    el.classList.add('settled');
    if (enterBtn) {
      enterBtn.disabled = false;
      enterBtn.removeAttribute('aria-hidden');
      /* 小电视同款按动音（switch-press.wav @0.4，与记忆锚点里的小电视、抽屉头 SET / OUT 同一枚）。
         两处顺序都要管，否则手机上这一声会被别人抢掉：
         1) 不能只挂 click —— 下面的 pressDelay 会把真 click 取消、600ms 后重放一个合成 click，
            手机端那时已经没有用户激活，首轮必被吞；
         2) 不能只挂按钮自己的 pointerdown —— document 上 capture 阶段的 kickGesture 会先一步
            拿这次手势去补播环境铺底，而手机一次手势通常只放行一个音频，按动音就只落个
            NotAllowedError，听起来就是「背景音先出现、点击声没了」。
         所以挂到 window 的捕获阶段：比 document 更早拿到这次手势的播放配额；铺底自身有
         手势补播兜底，晚一轮自然会回来。keydown 那一支留给键盘回车（click 只在没放过时补）。 */
      let bootEnterSfxDone = false;
      const playBootEnterSfx = () => {
        if (bootEnterSfxDone) return;
        bootEnterSfxDone = true;
        AUDIO.switchPress.play();
      };
      function clearBootEnterDown() {
        window.removeEventListener('pointerdown', onBootEnterDown, true);
        window.removeEventListener('touchstart', onBootEnterDown, true);
        window.removeEventListener('keydown', onBootEnterDown, true);
      }
      function onBootEnterDown(ev) {
        if (ev.target !== enterBtn && !enterBtn.contains(ev.target)) return;
        clearBootEnterDown();
        playBootEnterSfx();
      }
      window.addEventListener('pointerdown', onBootEnterDown, true);
      window.addEventListener('touchstart', onBootEnterDown, true);
      window.addEventListener('keydown', onBootEnterDown, true);
      enterBtn.addEventListener('click', () => {
        clearBootEnterDown();
        playBootEnterSfx();
        enterBtn.disabled = true;
        stopBootMoons();
        // 照抄 code_artifact：震屏爆发 → 标题沉坠/月相/按钮槽分层没入黑暗 → 黑幕 → 黑里出游戏
        el.classList.remove('shake');
        void el.offsetWidth;
        el.classList.add('shake');
        const burstMoons = el.querySelectorAll('#bootMoons .bm');
        burstMoons.forEach((m) => m.classList.add('burst'));
        const veil = document.getElementById('nm-veil');
        setTimeout(() => {
          // 照抄 code_artifact：标题沉坠没入黑暗（56px/失焦/变暗），月相26px，按钮槽18px
          burstMoons.forEach((m) => m.classList.remove('burst'));
          el.classList.add('exiting');
          setTimeout(() => {
            // 标题沉没后黑幕升满，启动层在黑后直撤
            if (veil) veil.classList.add('on');
            setTimeout(() => {
              el.remove();
              // 黑里放出游戏
              setTimeout(() => { if (veil) veil.classList.add('off'); }, 300);
              setTimeout(() => { if (veil) veil.remove(); }, 1150);
            }, 550);
          }, 920);
        }, 650);
      }, { once: true });
    } else {
      stopBootMoons();
      el.classList.add('done');
      setTimeout(() => el.remove(), 700);
    }
  }

  /* 七阶月相条（截图那排：新月 → 满月 → 残月）：只在启动层跑，启动结束即停。
     受光面路径算法与 code_artifact.html 同法：phase 0=新月、0.5=满月、1=回新月。 */
  const BOOT_MOON_PHASES = [0, 0.14, 0.25, 0.5, 0.75, 0.86, 1];
  let bootMoonEls = [];
  let bootMoonRaf = 0;

  function bootMoonPath(cx, cy, r, phase) {
    const p = ((phase % 1) + 1) % 1;
    if (p < 0.002 || p > 0.998) return '';
    if (Math.abs(p - 0.5) < 0.002) {
      return 'M ' + cx + ' ' + (cy - r) + ' A ' + r + ' ' + r + ' 0 1 1 ' + cx + ' ' + (cy + r) +
        ' A ' + r + ' ' + r + ' 0 1 1 ' + cx + ' ' + (cy - r) + ' Z';
    }
    const rx = Math.abs(Math.cos(p * 2 * Math.PI)) * r;
    if (p < 0.5) {
      const sweep = p < 0.25 ? 0 : 1;
      return 'M ' + cx + ' ' + (cy - r) + ' A ' + r + ' ' + r + ' 0 0 1 ' + cx + ' ' + (cy + r) +
        ' A ' + rx.toFixed(2) + ' ' + r + ' 0 0 ' + sweep + ' ' + cx + ' ' + (cy - r) + ' Z';
    }
    const sweep = p < 0.75 ? 1 : 0;
    return 'M ' + cx + ' ' + (cy - r) + ' A ' + r + ' ' + r + ' 0 0 0 ' + cx + ' ' + (cy + r) +
      ' A ' + rx.toFixed(2) + ' ' + r + ' 0 0 ' + sweep + ' ' + cx + ' ' + (cy - r) + ' Z';
  }

  function buildBootMoons() {
    const box = document.getElementById('bootMoons');
    if (!box || box.firstChild) return;
    bootMoonEls = BOOT_MOON_PHASES.map((p, idx) => {
      const center = idx === 3;
      const size = center ? 18 : 14;
      const r = center ? 6.5 : 5;
      const c = size / 2;
      const lit = bootMoonPath(c, c, r, p);
      const w = document.createElement('div');
      w.className = 'bm';
      w.innerHTML = '<svg width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size +
        '" fill="none"><circle cx="' + c + '" cy="' + c + '" r="' + r +
        '" fill="#2a1414" stroke="rgba(216,72,54,0.55)" stroke-width="0.65"/>' +
        (lit ? '<path d="' + lit + '" fill="#d8402f"/>' : '') + '</svg>';
      box.appendChild(w);
      return { el: w, phase: p };
    });
  }

  function startBootMoons() {
    buildBootMoons();
    if (!bootMoonEls.length || bootMoonRaf) return;
    if (motionOff()) {
      bootMoonEls.forEach((m, i) => m.el.classList.toggle('on', i === 3));
      return;
    }
    const CYCLE = 11; // 11 秒走完一次盈亏，和原稿一致
    const dotsEl = document.getElementById('bootDots');
    const t0 = performance.now();
    const tick = (now) => {
      const box = document.getElementById('bootMoons');
      if (!box || !box.isConnected) { bootMoonRaf = 0; return; }
      const elapsed = (now - t0) / 1000;
      const phase = (0.18 + elapsed / CYCLE) % 1;
      bootMoonEls.forEach((m) => {
        let diff = Math.abs(phase - m.phase);
        if (diff > 0.5) diff = 1 - diff;
        m.el.classList.toggle('on', diff < 0.11);
      });
      // 省略号循环：和原稿同式，0→3 个点轮转（elapsed 钳住 ≥0：
      // 首帧 rAF 时间戳可能比 t0 早几毫秒，负数会让 repeat(-1) 直接抛错）
      if (dotsEl) {
        const s = '.'.repeat(Math.floor(Math.max(0, elapsed) * 2.2) % 4);
        if (dotsEl.textContent !== s) dotsEl.textContent = s;
      }
      bootMoonRaf = requestAnimationFrame(tick);
    };
    bootMoonRaf = requestAnimationFrame(tick);
  }

  function stopBootMoons() {
    if (bootMoonRaf) cancelAnimationFrame(bootMoonRaf);
    bootMoonRaf = 0;
  }

  /* ---------------- 按需加载：不进启动必需项 ---------------- */

  const later = {
    bridge: null,
    deaths: null,
    archive: null
  };

  function ensure(key, file) {
    if (!file) return Promise.resolve(null);
    if (S[key]) return Promise.resolve(S[key]);
    if (later[key]) return later[key];
    later[key] = loadData('data/' + file)
      .then((v) => {
        S[key] = v;
        return v;
      })
      .catch(() => {
        S[key] = null;
        return null;
      });
    return later[key];
  }

  const ensureBridge = () => ensure('bridge', S.index && S.index.bridgeFile);
  const ensureDeaths = () => ensure('deaths', S.index && S.index.deathFile);
  const ensureArchive = () => ensure('archive', S.index && S.index.archiveFile);

  /* ---------------- 存档：刷新不清进度 ---------------- */

  const SAVE_KEY = 'novel-memorial:progress';

  function saveState() {
    try {
      const ids = [...S.appended].sort(
        (a, b) => (S.chapters.get(a) || {}).order - (S.chapters.get(b) || {}).order
      );
      localStorage.setItem(
        SAVE_KEY,
        JSON.stringify({
          v: (S.index && S.index.version) || '',
          n: S.order.length,
          appended: ids,
          read: [...S.read],
          skipped: [...S.skipped],
          end: S.endKind || null,
        })
      );
    } catch (e) {
      /* 隐私模式 / 存满：不影响阅读，只是刷新后会从头开始 */
    }
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return null;
      const st = JSON.parse(raw);
      if (!st || !Array.isArray(st.appended)) return null;
      // 数据集换了（幕数或版本变化）就作废旧存档，避免把 id 对到错的地方
      if (st.n !== S.order.length) return null;
      if (st.v !== ((S.index && S.index.version) || '')) return null;
      return st;
    } catch (e) {
      return null;
    }
  }

  /* ---------------- 三槽存档：数据组装与启封 ----------------
     存储层在 anchors/slots.js（属于存档模块，首屏不加载，主程序不引用它）。
     这里只做两件事：把 S 摊成槽数据、把槽数据还原成 S，推进系统本身一个字节不改。 */

  function maxOrder() {
    return S.order.reduce((m, id) => Math.max(m, (S.chapters.get(id) || {}).order || 0), 0);
  }

  function orderOf(id) {
    return (S.chapters.get(id) || {}).order || 0;
  }

  /** 当前进度 → 槽数据。far 取三者最大：历史最远幕、本次抵达最远幕、停留幕。 */
  function slotSnapshot(id) {
    const ids = [...S.appended].sort((a, b) => orderOf(a) - orderOf(b));
    const atId = ids.length ? ids[ids.length - 1] : S.order[0];
    const atOrder = orderOf(atId);
    const far = Math.max(S.farthest || 0, S.runMax || 0, atOrder);
    const sk = [...S.skipped]
      .map((x) => orderOf(x))
      .filter((o) => o > 0)
      .sort((a, b) => a - b);
    return { id: id, t: Date.now(), at: atId, far: far, end: S.endKind || null, sk: sk };
  }

  /** 交给存档模块做槽内字段校验用的上下文（它不认识章节，只认这几个函数） */
  function slotCtx() {
    return {
      v: (S.index && S.index.version) || '',
      n: S.order.length,
      maxOrder: maxOrder(),
      hasChapter(id) { return S.chapters.has(id); },
      orderOf(id) { return orderOf(id); }
    };
  }

  /** 槽数据 → 进度：已读集合由「order ≤ at 且不在 sk 里」推导，再交给 TEXT.restore */
  function slotRestore(slot) {
    if (transitionBusy()) return { ok: false, reason: 'busy' }; // 转场/死亡演出中不启封：在途链会落进新状态
    if (!slot || !S.chapters.has(slot.at)) return { ok: false, reason: 'corrupt' };
    const atOrder = orderOf(slot.at);
    if (!atOrder) return { ok: false, reason: 'corrupt' };

    const skip = new Set((slot.sk || []).filter((o) => Number.isInteger(o)));
    const ids = S.order.filter((id) => {
      const o = orderOf(id);
      return o > 0 && o <= atOrder && !skip.has(o);
    });
    if (!ids.length) return { ok: false, reason: 'corrupt' };

    const skippedIds = [];
    S.chapters.forEach((c) => { if (skip.has(c.order)) skippedIds.push(c.id); });

    TEXT.restore({ appended: ids, read: ids, skipped: skippedIds, end: slot.end || null }, slot.at);
    DEATH.raiseFarthest(slot.far); // 解锁只增不减：槽里的 far 是底线，不是上限
    saveState();                    // 自动存档跟着走：刷新后仍停在这里
    return { ok: true };
  }

  /* 摘要三段直接读章节元数据（day / place / title 原文）；缺失时交给上层显示占位。 */

  function slotDescribe(slot) {
    const c = slot && S.chapters.get(slot.at);
    if (!c) return null;
    return {
      order: c.order,
      day: String(c.day || '').trim(),
      place: String(c.place || '').trim(),
      title: String(c.title || '').trim()
    };
  }

  window.NM_SAVE = { snapshot: slotSnapshot, restore: slotRestore, ctx: slotCtx, describe: slotDescribe };

  /* ---------------- 基础 ---------------- */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function injectScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('脚本加载失败：' + src));
      document.head.appendChild(s);
    });
  }

  /** file:// 下用 <script> 读取 .js 镜像：脚本标签不受 CORS 限制 */
  async function loadViaMirror(p) {
    const src = p.replace(/\.json$/, '.js');
    const bucket = (window.__MIRROR__ = window.__MIRROR__ || {});
    if (!(p in bucket)) await injectScript(src);
    if (!(p in bucket)) throw new Error('镜像未注册：' + src);
    return bucket[p];
  }

  /**
   * 统一数据入口。
   *   http(s):// → fetch 读 JSON（权威数据）
   *   file://    → <script> 读 .js 镜像（派生数据，内容与 JSON 同哈希）
   * 两条路返回同一结构，后续逻辑无差别。
   */
  async function loadData(p) {
    if (location.protocol === 'file:') return loadViaMirror(p);
    try {
      const res = await fetch(p, { cache: 'no-cache' });
      if (!res.ok) throw new Error(p + ' → HTTP ' + res.status);
      return res.json();
    } catch (e) {
      return loadViaMirror(p);
    }
  }

  /** 轻量校验和：仅在 ?digest=1 时导出，用于比对两种运行环境 */
  function fnv1a(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  /** 根据当前打开方式给出可直接复制的启动命令 */
  function serveHint() {
    let dir = '';
    try {
      if (location.protocol === 'file:') {
        dir = decodeURIComponent(location.pathname).replace(/\/[^/]*$/, '');
      }
    } catch (e) {
      dir = '';
    }
    const cd = dir ? 'cd "' + dir + '" && ' : '在项目目录执行 ';
    return cd + 'python3 -m http.server 8000';
  }

  function fatal(e) {
    const boot = document.getElementById('boot');
    if (boot) boot.remove();
    flow.innerHTML =
      '<div class="ch"><h2><span>数据加载失败</span>无法读取章节数据</h2>' +
      '<p>' + esc(e && e.message ? e.message : String(e)) + '</p>' +
      '<p>本项目正式运行需要静态 HTTP 服务器。复制这一行到终端：</p>' +
      '<p><code>' + esc(serveHint()) + '</code></p>' +
      '<p>然后访问 <code>http://localhost:8000/</code>。</p>' +
      '<p style="font-size:.85em;opacity:.75">若直接双击打开 HTML，浏览器会拦截数据文件读取，' +
      '这是浏览器的限制，不是文件损坏。</p></div>';
  }

  /* ---------------- 场景 ---------------- */

  /** 把 ASSETS.scene 的四层图挂到当前场景的 .layer 上。
      场景可替换，所以每次 stage:mount 都要重跑，不能只在启动时铺一次。
      内联 SVG 画的层（城市场景）跳过：.layer.img 会 display:none 掉 svg，
      而 city 与 road 共用同一套 data-k，一旦填了素材就会把整座城市吃掉。 */
  function applySceneAssets() {
    document.querySelectorAll('#scene .layer').forEach((l) => {
      if (l.querySelector('svg')) return;
      const u = ASSETS.scene[l.dataset.k];
      if (u) {
        l.style.backgroundImage = 'url(' + u + ')';
        l.classList.add('img');
      }
    });
  }

  function applyAssets() {
    if (ASSETS.paper) read.style.backgroundImage = 'url(' + ASSETS.paper + ')';
    window.DICE.setAssets(ASSETS.die);
    window.DICE.reset();
  }

  /* 小队标签（图片版）：「你」永远在最上面，其他队员按传入的顺序追加。
     队伍变化后调用 renderSquad() 即可刷新，不必重绘整页。

     入队 / 离队 / 补位三段式：
       ① 离队者原地播放「右移 + 淡出」，期间仍占位；
       ② 全部撤出后，先记录保留者的旧 rect（First），再移除离队节点、插入新节点；
       ③ 记录新 rect（Last），对位置变化者做补位，新队员错峰入场。
     位移一律走 CSS translate 属性，不碰 transform——标签靠 transform 对齐分栏线。 */
  const SQUAD_MOTION = {
    enter: { dx: 18, ms: 300, ease: 'cubic-bezier(0.22, 1, 0.36, 1)', gap: 70 },
    leave: { dx: 14, ms: 230, ease: 'ease-in' },
    flip: { ms: 300, ease: 'cubic-bezier(0.22, 1, 0.36, 1)' }
  };
  const squadQueue = { busy: false, pending: null };

  /* 队伍变更音效已搬到 js/audio.js（AUDIO.squad.play()）：入队 / 离队共用一声，
     只在标签全部落位后响一次；一次更新里不管增减几名队员，都只响一次。
     这里只留业务状态：armed = 首帧渲染算初始状态不发声，gen = 一次有效变化只响一声。 */
  const squadSfx = { armed: false, gen: 0 };

  /* 落位后发声（审计 P2）：队伍有进出即响，不再等 WAAPI 全部 finished（省 230–530ms 体感延迟）；
     期间又来了新的队伍变化就作废，交给新一轮自己发声，保证「一次有效变化 = 一声」 */
  function queueSquadSfx(anims) {
    const gen = ++squadSfx.gen;
    if (gen === squadSfx.gen) AUDIO.squad.play();
  }

  function motionOff() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function squadRole(i) {
    return i === 0 ? 'leader' : i === 1 ? 'second' : 'other';
  }

  function paintTag(el, role) {
    const t = ASSETS.squadTags[role];
    el.className = 'tg' + (role === 'leader' ? ' lead' : '');
    el.dataset.role = role;
    el.style.setProperty('--w', t.w);
    el.style.setProperty('--h', t.h);
    el.style.setProperty('--tilt', t.tilt + 'deg');
    el.style.setProperty('--tail', t.tail);
    el.style.setProperty('--cx', t.cx);
    el.style.setProperty('--cy', t.cy);
    el.style.setProperty('--img', 'url(' + t.src + ')');
  }

  function makeTag(name, role) {
    const el = document.createElement('span');
    const b = document.createElement('i');
    el.dataset.name = name;
    paintTag(el, role);
    b.textContent = name;
    el.appendChild(b);
    return el;
  }

  /* squad 数据只有名字、没有 id；同名队员外观完全一致、本就可互换，
     所以按「名字多重集」配对：顺序变化只走补位，不会被误判成离队 + 入队 */
  function pairTags(box, names) {
    const pool = new Map();
    Array.prototype.forEach.call(box.children, (el) => {
      const n = el.dataset.name || '';
      if (!pool.has(n)) pool.set(n, []);
      pool.get(n).push(el);
    });
    const kept = names.map((n) => {
      const arr = pool.get(n);
      return arr && arr.length ? arr.shift() : null;
    });
    const leaving = [];
    pool.forEach((arr) => { leaving.push.apply(leaving, arr); });
    return { kept: kept, leaving: leaving };
  }

  async function applySquad(names) {
    const box = $('#squad');
    if (!box) return;
    const armed = squadSfx.armed;
    const pairs = pairTags(box, names);
    const kept = pairs.kept;
    const leaving = pairs.leaving;
    const still = motionOff();

    /* ① 撤出：占位保留，动画结束才移除；finished 可能因取消而 reject，吞掉以免队列中断 */
    if (leaving.length && !still) {
      await Promise.all(leaving.map((el) => el.animate([
        { translate: '0 0', opacity: 1 },
        { translate: SQUAD_MOTION.leave.dx + 'px 0', opacity: 0 }
      ], {
        duration: SQUAD_MOTION.leave.ms,
        easing: SQUAD_MOTION.leave.ease,
        fill: 'forwards'
      }).finished.catch(() => {})));
    }
    if (!box.isConnected) return;

    /* ② First：离队节点还占着位置时，记录保留者的旧位置 */
    const first = new Map();
    kept.forEach((el) => { if (el) first.set(el, el.getBoundingClientRect()); });
    leaving.forEach((el) => el.remove());

    /* ③ 重排 + 插入新节点 */
    const added = [];
    names.forEach((n, i) => {
      const role = squadRole(i);
      let el = kept[i];
      if (!el) {
        el = makeTag(n, role);
        if (i > 0) added.push(el); // 队长常驻，永远不做入场动画
      } else {
        paintTag(el, role);
      }
      box.appendChild(el);
    });
    fitSquad();
    if (!box.isConnected) return;

    /* ④ Last + 补位：只对位置真的变了的保留者做位移，不重播入场、不改透明度 */
    const moves = [];
    if (!still) {
      kept.forEach((el) => {
        if (!el) return;
        const f = first.get(el);
        if (!f) return;
        const l = el.getBoundingClientRect();
        const dx = f.left - l.left;
        const dy = f.top - l.top;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
        moves.push(el.animate([{ translate: dx + 'px ' + dy + 'px' }, { translate: '0 0' }], {
          duration: SQUAD_MOTION.flip.ms,
          easing: SQUAD_MOTION.flip.ease
        }));
      });
      added.forEach((el, k) => {
        moves.push(el.animate([
          { translate: -SQUAD_MOTION.enter.dx + 'px 0', opacity: 0 },
          { translate: '0 0', opacity: 1 }
        ], {
          duration: SQUAD_MOTION.enter.ms,
          delay: k * SQUAD_MOTION.enter.gap,
          easing: SQUAD_MOTION.enter.ease,
          fill: 'backwards'
        }));
      });
    }

    /* ⑤ 队伍确实有人进或出，才在落位后响一声（顺序调整不算） */
    if (armed && (added.length || leaving.length)) queueSquadSfx(moves);
  }

  /* 串行消费：动画进行中的调用只覆盖 pending，保证最终显示始终追上最新数据 */
  function renderSquad(names) {
    squadQueue.pending = ['你'].concat(Array.isArray(names) ? names : []);
    if (squadQueue.busy) return;
    squadQueue.busy = true;
    (async () => {
      try {
        while (squadQueue.pending) {
          const target = squadQueue.pending;
          squadQueue.pending = null;
          await applySquad(target);
        }
      } finally {
        squadQueue.busy = false;
      }
    })();
  }

  /* 名字太长时只缩小字号，让它待在标签中间的平整区域里；标签本身不会被拉宽 */
  function fitSquad() {
    document.querySelectorAll('#squad .tg').forEach((s) => {
      const b = s.firstChild;
      b.style.fontSize = '';
      let f = parseFloat(getComputedStyle(b).fontSize);
      const max = s.offsetWidth * 0.62;
      while (b.offsetWidth > max && f > 8) {
        f -= 0.5;
        b.style.fontSize = f + 'px';
      }
    });
  }

  function buildScene() {
    const idx = S.index || {};

    // 场景层：由 scenes/stage/*.js 提供 DOM，切换器只做替换（无过渡）
    // 缺省公路；具体场景来自 data/<dataset>/scenes.json 的 scene 字段
    if (window.Stage) window.Stage.show((S.scenes && S.scenes.scene) || 'road');

    const place = $('#place');
    if (place) {
      place.innerHTML = esc(idx.place || '') + '<small>' + esc(idx.day || '') + '</small>';
    }

    // 天气层：粒子由 scenes/fx/ash.js 负责；种类与数量来自 scenes.json
    // 允许 'ash' 与 'none'（显式关闭）；其他取值按 ash 处理并告警，避免配置拼错后静默无粒子
    const wxCfg = (S.scenes && S.scenes.weather) || {};
    let wxKind = wxCfg.kind || 'ash';
    if (wxKind !== 'ash' && wxKind !== 'none') {
      console.warn('[fx] 未知天气：' + wxKind + '，按 ash 处理');
      wxKind = 'ash';
    }
    const ash = $('#ash');
    if (ash && window.FX && window.FX.ash) {
      ash.innerHTML = '';
      if (wxKind === 'ash') window.FX.ash.mount(ash, { count: wxCfg.count || 26 });
    }

    const pins = $('#pins');
    if (pins) {
      (idx.markers || []).forEach((m) => {
        const b = document.createElement('span');
        b.className = 'pin';
        b.style.cssText = 'left:' + m.x + '%;top:' + m.y + '%';
        b.textContent = m.label || '';
        const u = (ASSETS.pins.byId && ASSETS.pins.byId[m.id]) || ASSETS.pins.icon;
        if (u) {
          b.classList.add('pimg');
          b.style.setProperty('--pi', 'url(' + u + ')');
        }
        pins.appendChild(b);
      });
    }

    renderSquad(idx.squad);
    squadSfx.armed = true; // 首次渲染算初始状态，不发声；之后每次队伍变化才响

    const wk = '日一二三四五六';
    const tick = () => {
      const d = new Date();
      const ck = $('#ck');
      const cd = $('#cd');
      if (ck) ck.textContent = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      if (cd) cd.textContent = d.getFullYear() + '.' + (d.getMonth() + 1) + '.' + d.getDate() + ' 周' + wk[d.getDay()];
    };
    tick();
    setInterval(tick, 15000);

    // 场景视差（审计 P1）：仅非触控细指针设备启用，rAF 合帧 + 缓存 rect/节点；
    // 触摸设备直接不启用，避免 pointermove 高频触发强制布局
    const scene = $('#scene');
    if (scene && window.matchMedia && window.matchMedia('(hover:hover) and (pointer:fine)').matches) {
      let layers = null;
      let pRaf = 0;
      const applyPar = (px) => {
        pRaf = 0;
        if (!layers) layers = document.querySelectorAll('.layer');
        layers.forEach((l, i) => {
          l.style.transform = 'translateX(' + px * i * -9 + 'px)';
        });
      };
      scene.addEventListener('pointermove', (e) => {
        if (pRaf) return;
        const r = scene.getBoundingClientRect();
        const px = (e.clientX - r.left) / r.width - 0.5;
        pRaf = requestAnimationFrame(() => applyPar(px));
      }, { passive: true });
    }
  }

  /* ---------------- 阅读流 ----------------
     渲染主体在 js/text.js（window.TEXT）：幕标题、appendChapter、chain、addContinue、
     长文本折叠、直达最末、选项与叙述块、跳过推导、终局、存档重放。
     本文件只保留入口调用与「左栏跟着当前幕走」这一处场景侧同步（syncPlace）。 */

  /** 左栏的地点、时间与小队跟着当前这一幕走 */
  function syncPlace(c) {
    if (!c) return;
    const place = $('#place');
    if (place && c.place) {
      place.innerHTML = esc(c.place) + '<small>' + esc(c.day || '') + '</small>';
    }
    if (Array.isArray(c.squad)) renderSquad(c.squad);
  }

  /* ---------------- 长文本折叠 / 末尾导航 ----------------
     实现已整体搬到 js/text.js：折叠只作用于渲染出来的 DOM，不动 S.chapters、存档与幕顺序。
     「加载更多」只把折起来的幕放回来；「直达最末」只负责定位到最后一幕。
     特效感知循环与滚动监听从这里搬进了 TEXT.init（mountToEnd），本文件不再重复注册。 */

  /* ---------------- 选项（唯一决定去向） ----------------
     evidenceHTML / openOptions / bridgeHTML / appendBridgeTail / choose / 等待层
     已整体搬到 js/text.js。去向仍然只由选项的 goto 决定，骰子不参与。 */

  /* ---------------- 跳过状态：由原作顺序推导 ----------------
     deriveSkipped / markSkipped 在 js/text.js。原作是线性连载，order 即原帖发布顺序；
     从 A 跳到 B 时，凡是 order 落在 (A.order, B.order) 之间的章节即为「被跳过」。 */

  /* ---------------- 失血（累计三次失败触发，只染边缘，不做运动） ---------------- */

  const BLEED_MS = 180000;
  const BLEED_GRADIENT =
    'radial-gradient(ellipse 58% 62% at 62% 46%,' +
    'rgba(122,18,18,0) 40%, rgba(122,18,18,.10) 66%,' +
    'rgba(122,18,18,.22) 86%, rgba(122,18,18,.34) 100%)';
  let bleedAnim = null;

  /** 覆盖层同样由 JS 自建：不改正文容器、不占布局、不吃点击 */
  function ensureBleedVeil() {
    let v = document.getElementById('bleedVeil');
    if (!v) {
      v = document.createElement('div');
      v.id = 'bleedVeil';
      v.setAttribute('aria-hidden', 'true');
      document.body.appendChild(v);
    }
    v.style.position = 'fixed';
    v.style.inset = '0';
    v.style.zIndex = '10';
    v.style.pointerEvents = 'none';
    v.style.overflow = 'hidden';
    v.style.background = BLEED_GRADIENT;
    v.style.opacity = '0';
    return v;
  }

  function stopBleedVeil() {
    if (bleedAnim) {
      try {
        bleedAnim.cancel();
      } catch (e) {
        /* noop */
      }
      bleedAnim = null;
    }
    const v = document.getElementById('bleedVeil');
    if (v) v.remove();
  }

  /**
   * 3 分钟时间线，只有两次变化：显现、变浅，末尾淡出。
   * 0–3s 显现到满强度 → 60s 保持 → 60–65s 降到 0.6 → 175s 保持 → 175–180s 淡出。
   * 不做缩放、不做呼吸、不让红色向中心扩散。
   */
  /**
   * 3 分钟时间线：开场先给一次「呼吸」再定住，之后只有变浅与淡出。
   * 0–1.5s 升到满 → 2.4s 退回 0.55 → 3.6s 再回到满（这一起一落就是那次呼吸）
   * → 60s 保持 → 60–65s 降到 0.6 → 175s 保持 → 175–180s 淡出。
   * 不做缩放、不做持续脉动、不让红色向中心扩散。
   */
  function runBleedVeil() {
    stopBleedVeil();
    const v = ensureBleedVeil();
    const frames = [
      { opacity: 0, offset: 0 },
      { opacity: 1, offset: 1500 / BLEED_MS },
      { opacity: 0.55, offset: 2400 / BLEED_MS },
      { opacity: 1, offset: 3600 / BLEED_MS },
      { opacity: 1, offset: 60000 / BLEED_MS },
      { opacity: 0.6, offset: 65000 / BLEED_MS },
      { opacity: 0.6, offset: 175000 / BLEED_MS },
      { opacity: 0, offset: 1 }
    ];
    const finish = () => {
      bleedAnim = null;
      v.remove();
    };
    if (typeof v.animate === 'function') {
      bleedAnim = v.animate(frames, { duration: BLEED_MS, easing: 'linear', fill: 'forwards' });
      bleedAnim.onfinish = finish;
      bleedAnim.oncancel = finish;
    } else {
      setTimeout(finish, BLEED_MS);
    }
  }

  /* ---------------- 终局 ----------------
     showEnd() 已搬到 js/text.js（与「故事暂时停在这里」文案一起）。 */

  /* ---------------- 抽屉：幕索引 / 馆藏室 ---------------- */

  const sheet = $('#sheet');
  const sbody = $('#sbody');
  let sheetOpenedAt = 0; // 上一次打开抽屉的时刻，用来挡掉「打开它的那一次点击」

  function openSheet(title, tabs, fill) {
    const titleEl = $('#stitle .tt'); // h2 里还有计数器，只写文字那一格
    if (titleEl) titleEl.textContent = title;
    else $('#stitle').textContent = title;
    const tabsEl = $('#tabs');
    tabsEl.innerHTML = '';
    if (tabs && tabs.length) {
      tabsEl.style.display = 'flex';
      tabs.forEach(([key, label], i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.className = i ? '' : 'on';
        b.addEventListener('click', () => {
          AUDIO.switchPress.play(); // tab 按动音：与 OUT（汉堡键）同一枚 switch-press
          [...tabsEl.children].forEach((x) => x.classList.remove('on'));
          b.classList.add('on');
          fill(key);
        });
        tabsEl.appendChild(b);
      });
      fill(tabs[0][0]);
    } else {
      tabsEl.style.display = 'none';
      fill(null);
    }
    sheet.classList.add('open');
    sheet.classList.toggle('has-eye', title === '馆藏室'); // 眼球只在馆藏室出现
    AUDIO.pageTurn.play(); // 入口按动音：翻开这一格抽屉就是翻一页
    sheetOpenedAt = performance.now(); // 打开这一下不要被“点外部关闭”吃掉
    const box = $('#sx') && $('#sx').querySelector('input');
    if (box) box.checked = false; // 每次打开都回到三条线
  }

  /** 只有玩家真正点开过「已解锁」卡的那几栏，关闭时才归档 */
  function archiveAllUnlocked() {
    if (!arcViewedTabs.size) return;
    const set = loadArchived();
    let changed = false;
    arcViewedTabs.forEach((tab) => {
      ((S.archive && S.archive.tabs && S.archive.tabs[tab]) || []).forEach((a) => {
        if (archiveStatus(a) === 'unlocked') {
          set.add(String(a.id));
          changed = true;
        }
      });
    });
    arcViewedTabs.clear();
    if (changed) saveArchived();
  }

  function closeSheet() {
    const wasArchive = sheet.classList.contains('has-eye');
    sheet.classList.remove('open');
    // 测试版：焦点别留在屏外的抽屉里，手机上困住的焦点会接着吃手势
    try { const a = document.activeElement; if (a && sheet.contains(a) && a.blur) a.blur(); } catch (e) {}
    // 测试版：关后抖一下合成层，部分手机上 fixed 抽屉开合会把 #read 的合成搞死（手指失灵）
    setTimeout(() => {
      try {
        const r = document.getElementById('read');
        r.style.transform = 'translateZ(0)'; void r.offsetHeight; r.style.transform = '';
      } catch (e) {}
    }, 500);
    if (wasArchive) archiveAllUnlocked(); // 退出馆藏室＝读过了
  }

  /**
   * 回到某一幕的判定点重选：删掉该幕之后已追加的所有内容，
   * 阅读状态回退到这一幕，再重新开出这一轮的选项。
   * 只对「已读且带判定点」的幕开放。
   */
  function rewindTo(id) {
    if (transitionBusy()) return false; // 转场/死亡演出中不回退：在途链会落进新状态
    const sec = flow.querySelector('section[data-id="' + id + '"]');
    const node = S.nodes.find((n) => n.afterChapter === id);
    if (!sec || !node || !S.read.has(id)) return false;

    let n = sec.nextElementSibling;
    while (n) {
      const next = n.nextElementSibling;
      n.remove();
      n = next;
    }

    const idx = S.order.indexOf(id);
    const keep = new Set(S.order.slice(0, idx + 1));
    [...S.read].forEach((x) => { if (!keep.has(x)) S.read.delete(x); });
    [...S.appended].forEach((x) => { if (!keep.has(x)) S.appended.delete(x); });
    S.skipped.clear();
    S.finished = false;
    S.endKind = null;
    S.node = null;
    DEATH.clear(); // 重开＝死亡红层到此为止

    syncPlace(S.chapters.get(id));
    TEXT.openOptions(node);
    TEXT.applyFold(); // 回跳后幕数会变少：按新的幕数重算折叠，别让上一轮的 .folded 留在剩下的幕上
    TEXT.scrollToNew(sec);
    saveState();
    return true;
  }

  /* ---------------- 幕索引计数器：滚动数字 + 清单联动 ----------------
     机制照搬参考稿（Desktop/计数器.html）：digit-window 裁切、digit-strip 十格上下平移，
     数字落位靠 transform 的 .12s 过渡。这里只接数据，不重画设计：
     - 值＝按侧边滚动条的比例换算实际幕号：不拖是第 1 幕，滑到底是最后一幕（scrollTop / 可滚距离）
     - 打开抽屉时把列表放到「读者此刻所在幕」对应的滚动位置，再把数字直接写进去，不出现 0 → N 的滚动
     - 联动只作用在行的标题上（.rl），右侧的已读 / 未读 / 重选不参与
     - 馆藏室没有清单，计数器由 CSS 关掉（#sheet:not(.has-eye)） */
  const sxCount = $('#sxCount');
  let countStrips = [];
  let countRow = null; // 当前高亮行：只在换行时改两个 class，不每帧遍历整张清单
  let countFrame = 0;

  /** 按最大幕号的位数建「波浪线 + 数字位」：58 幕两位、692 幕三位；位数没变就复用，不重建 DOM */
  function buildCounter(digits) {
    if (!sxCount) return;
    const n = Math.max(1, digits | 0);
    if (countStrips.length === n) return;
    sxCount.innerHTML = '';
    countStrips = [];
    const tilde = document.createElement('span');
    tilde.className = 'tilde';
    tilde.textContent = '~';
    sxCount.appendChild(tilde);
    for (let i = 0; i < n; i++) {
      const win = document.createElement('span');
      win.className = 'digit-window';
      const strip = document.createElement('span');
      strip.className = 'digit-strip';
      for (let d = 0; d < 10; d++) {
        const cell = document.createElement('span');
        cell.textContent = String(d);
        strip.appendChild(cell);
      }
      win.appendChild(strip);
      sxCount.appendChild(win);
      countStrips.push(strip);
    }
  }

  /** animate=false：先关过渡再落位，强制一次回流后把过渡放回去（打开抽屉那一次用） */
  function rollCounter(order, animate) {
    if (!sxCount || !countStrips.length) return;
    const text = String(Math.max(0, Math.round(order) || 0))
      .padStart(countStrips.length, '0')
      .slice(-countStrips.length);
    if (!animate) sxCount.classList.add('no-roll');
    for (let i = 0; i < countStrips.length; i++) {
      countStrips[i].style.transform = 'translate3d(0,' + -Number(text[i]) * 10 + '%,0)';
    }
    if (!animate) {
      void sxCount.offsetWidth; // 这一帧不要跑过渡
      sxCount.classList.remove('no-roll');
    }
  }

  function markRow(row) {
    if (row === countRow) return;
    if (countRow) {
      countRow.classList.remove('now');
      countRow.removeAttribute('aria-current');
    }
    countRow = row;
    if (countRow) {
      countRow.classList.add('now');
      countRow.setAttribute('aria-current', 'true');
    }
  }

  /** 读者此刻所在的一幕＝已追加剧情的最后一幕；还没开始读就落在第一幕 */
  function currentOrder() {
    const ids = [...S.appended].sort(
      (a, b) => ((S.chapters.get(a) || {}).order || 0) - ((S.chapters.get(b) || {}).order || 0)
    );
    const c = ids.length ? S.chapters.get(ids[ids.length - 1]) : null;
    if (c) return c.order;
    const first = S.chapters.get(S.order[0]);
    return first ? first.order : 1;
  }

  /* tops[i] = 第 i 行顶边贴到视口顶时的 scrollTop：点开定位与滚轮停靠共用同一把尺 */
  function indexRowTops() {
    const rows = sbody.children;
    const tops = [0];
    let y = 0;
    for (let i = 0; i < rows.length; i++) {
      y += rows[i].getBoundingClientRect().height;
      tops.push(y);
    }
    return tops;
  }

  /** 把「读者此刻所在幕」换算成滚动条位置，再把数字直接写进去（首帧不播 0 → N） */
  function setupCounter() {
    if (!sxCount) return;
    const maxOrder = S.order.reduce(
      (m, id) => Math.max(m, (S.chapters.get(id) || {}).order || 0),
      0
    );
    buildCounter(String(maxOrder || S.order.length).length);
    countRow = null; // 清单整张重画过，旧引用作废
    const order = currentOrder();
    const rows = sbody.children;
    let idx = 0;
    for (let i = 0; i < rows.length; i++) {
      if (Number(rows[i].dataset.order) === order) idx = i;
    }
    // 点开与滚轮共用同一把尺：直接落到真实行顶，不再按均匀比例估
    const max = sbody.scrollHeight - sbody.clientHeight;
    const tops = indexRowTops();
    const at = Math.min(tops.length - 1, Math.max(0, idx));
    if (max > 0) sbody.scrollTop = Math.min(max, Math.max(0, tops[at]));
    markRow(rows[idx] || null);
    rollCounter(order, false);
  }

  /** 滚动：按侧边拖动槽的比例换算幕号——不拖是第 1 幕，滑到底是最后一幕 */
  function syncCountFromScrollbar(animate) {
    if (!sxCount || !countStrips.length) return;
    if (!sheet.classList.contains('open')) return;
    const rows = sbody.children;
    if (!rows.length) return;
    const max = sbody.scrollHeight - sbody.clientHeight;
    const p = max > 0 ? Math.min(1, Math.max(0, sbody.scrollTop / max)) : 0;
    const row = rows[Math.round(p * (rows.length - 1))];
    markRow(row);
    rollCounter(Number(row.dataset.order) || 0, animate);
  }

  /** 一帧最多算一次：滚动事件本身很密。后到的请求直接顶掉上一帧，不会因为丢帧把计数器卡死 */
  function queueCountSync() {
    if (!sxCount) return;
    if (countFrame) cancelAnimationFrame(countFrame);
    if (document.hidden) {
      countFrame = 0;
      syncCountFromScrollbar(true);
      return;
    }
    countFrame = requestAnimationFrame(() => {
      countFrame = 0;
      syncCountFromScrollbar(true);
    });
  }

  /* ============================================================
     索引滚动停靠：按「行」走，落点用阻尼跟随——和 潮水.html 里
     currentLevel += (scrollProgress - currentLevel) * 0.08 是同一套：
     目标与显示分离，每帧只追一小截，不设任何定时器。
     滚轮不直接滚：先攒位移，满一行才把目标行推进一行
     （1.5 行 → 1 行，2.6 行 → 2 行）；不满一行目标不动，画面一步不动。
     显示位置每帧追目标一截，越追越慢，所以起步是软的，不是等一段再窜。
     ============================================================ */
  if (sbody) {
    const EASE = 0.18;    // 每帧追多少（潮水用 0.08；滚动要跟手，取大一档）
    const EPS = 0.5;      // 差这么多像素就算到位
    let acc = 0;          // 攒着的滚轮位移（px，正即向下）
    let targetRow = null; // 目标行（整数）；null＝基准还没定
    let targetY = 0;      // 目标 scrollTop
    let dampFrame = 0;
    let dampLast = 0;
    let dampStill = -1;   // 上一帧的 scrollTop：连续两帧一样说明已经滚到头了

    /* 行顶尺统一走外层的 indexRowTops，块内不再另建一把尺 */
    function damping(now) {
      const dt = dampLast ? Math.min(64, now - dampLast) : 16.7;
      dampLast = now;
      const k = 1 - Math.pow(1 - EASE, dt / 16.7);   // 掉帧也追同样的比例
      const cur = sbody.scrollTop;
      const diff = targetY - cur;
      if (Math.abs(diff) <= EPS) {
        if (cur !== targetY) sbody.scrollTop = targetY;
        dampFrame = 0;
        dampLast = 0;
        dampStill = -1;
        return;
      }
      if (cur === dampStill) {                       // 追不动了：补一次，写不进就停
        sbody.scrollTop = targetY;
        dampFrame = 0;
        dampLast = 0;
        dampStill = -1;
        return;
      }
      dampStill = cur;
      sbody.scrollTop = cur + diff * k;
      dampFrame = requestAnimationFrame(damping);
    }

    function aim() {
      if (dampFrame) return;
      dampLast = 0;
      dampStill = -1;
      dampFrame = requestAnimationFrame(damping);
    }

    /* 键盘 / 拖右缘墨条 / 改窗口：交回原生滚动，别把人家的位置拽回来 */
    function abandon() {
      if (dampFrame) cancelAnimationFrame(dampFrame);
      dampFrame = 0;
      dampLast = 0;
      dampStill = -1;
      targetRow = null;
      acc = 0;
    }

    sbody.addEventListener('wheel', (e) => {
      if (e.ctrlKey) return;                                   // 双指捏合缩放不接管
      const max = Math.max(0, sbody.scrollHeight - sbody.clientHeight);
      if (max <= 0) return;
      // 合并进主项目时补的护栏：馆藏室也用这只 #sbody 滚，那里是卡片不是 .row，不接管
      const head = sbody.firstElementChild;
      if (!head || !head.classList.contains('row')) return;
      e.preventDefault();                                      // 原生滚动先别跑
      acc += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      const tops = indexRowTops();
      const n = tops.length - 1;
      const h = n ? tops[n] / n : 0;                           // 一行的度量＝平均行高
      if (h <= 0) return;
      const cur = sbody.scrollTop;
      if (targetRow === null) {
        targetRow = 0;
        for (let i = 1; i <= n; i++) {
          if (Math.abs(tops[i] - cur) < Math.abs(tops[targetRow] - cur)) targetRow = i;
        }
        targetY = cur;                                         // 先不抢位：攒够一行才走
      }
      const steps = Math.trunc(acc / h);                       // 满几行走几行；不满一行＝0
      if (steps) {
        acc -= steps * h;                                      // 只消费整行，余数留到下次
        targetRow = Math.min(n, Math.max(0, targetRow + steps));
        targetY = Math.min(max, Math.max(0, tops[targetRow])); // 落点就是那一行的顶边
      }
      aim();
    }, { passive: false });

    document.addEventListener('pointerdown', abandon, { passive: true, capture: true });
    document.addEventListener('keydown', abandon, { passive: true, capture: true });
    window.addEventListener('resize', abandon, { passive: true });
  }

  function openIndex() {
    openSheet('幕索引', null, () => {
      sbody.innerHTML = S.order
        .map((id) => {
          const c = S.chapters.get(id);
          const isRead = S.read.has(id);
          const isSkipped = S.skipped.has(id);
          const hasNode = S.nodes.some((n) => n.afterChapter === id);
          let tail;
          if (isRead && hasNode) {
            // 已读的判定点＝存档点，可以退回去重选
            tail = '<button class="st re" type="button" data-re="' + id + '">重选</button>';
          } else if (isRead) {
            tail = '<span class="st">已读</span>';
          } else if (isSkipped) {
            tail = '<button class="st sk" type="button" data-id="' + id + '">已跳过 · 补读</button>';
          } else {
            tail = '<span class="st">未读</span>';
          }
          const label = '第 ' + c.order + ' 幕' + (c.title ? ' · ' + esc(c.title) : '');
          return (
            '<div class="row" data-order="' + c.order + '">' +
            '<span class="rl"><i class="dot" aria-hidden="true"></i>' + label + '</span>' +
            tail +
            '</div>'
          );
        })
        .join('');
      sbody.querySelectorAll('[data-id]').forEach((b) => {
        b.addEventListener('click', () => {
          closeSheet();
          const sec = TEXT.appendChapter(S.chapters.get(b.dataset.id), true);
          TEXT.scrollToNew(sec);
        });
      });
      sbody.querySelectorAll('[data-re]').forEach((b) => {
        b.addEventListener('click', () => {
          closeSheet();
          rewindTo(b.dataset.re);
        });
      });
      setupCounter(); // 建数字位 + 定位到读者此刻所在幕（首帧不播动画）
    });
  }

  const ARCHIVE_TABS = [
    ['note', '作者的话'],
    ['reader', '读者互动'],
    ['memorial', '纪念资料'],
    ['pending', '未归类']
  ];

  function archiveHTML(tab) {
    const list = (S.archive && S.archive.tabs && S.archive.tabs[tab]) || [];
    if (!list.length) return '<div class="card"><small>暂无条目。</small></div>';
    return list
      .map((a) => {
        const ph = a.placeholder ? '<span class="ph">占位</span>' : '';
        const meta = '<small>' + esc(a.meta || '') + '</small>';
        const quote = a.quote ? '<blockquote>' + esc(a.quote) + '</blockquote>' : '';
        const body = a.reply || a.description || '';
        const url = a.url ? '<div><small>原始链接：' + esc(a.url) + '</small></div>' : '';
        return (
          '<div class="card" data-floor="' + esc(a.floorId || '') + '">' +
          meta + '<div>' + ph + esc(a.title || '内容不详') + '</div>' +
          quote + (body ? '<div class="reply">' + esc(body) + '</div>' : '') + url + '</div>'
        );
      })
      .join('');
  }

  /* ---------------- 每栏内部的三状态：待解锁 / 已解锁 / 已归档 ---------------- */

  const ARCHIVE_READ_KEY = 'novel-memorial:archive-read';
  const ARC_KINDS = [
    ['locked', '待解锁'],
    ['unlocked', '已解锁'],
    ['archived', '已归档']
  ];
  let arcKind = 'unlocked'; // 当前栏里选中的状态
  let arcViewedTabs = new Set(); // 这次打开馆藏室时，点开过「已解锁」卡的栏
  /** 卡面左上角的机位编号 */
  const ARC_CODES = { locked: 'CH-01', unlocked: 'CH-02', archived: 'CH-03' };

  /** 三张卡的图标：24 网格实心图形（锁 / 开锁 / 归档箱），只用路径，不引素材 */
  const ARC_ICON = {
    locked:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 9h-1V7a4 4 0 0 0-8 0v2H7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2Zm-7-2a2 2 0 0 1 4 0v2h-4V7Zm3 9.73V18a1 1 0 1 1-2 0v-1.27a2 2 0 1 1 2 0Z"/></svg>',
    unlocked:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 9H9V7a3 3 0 0 1 5.83-1h2.06A5 5 0 0 0 7 7v2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2Zm-4 7.73V18a1 1 0 1 1-2 0v-1.27a2 2 0 1 1 2 0Z"/></svg>',
    archived:
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 4H4a2 2 0 0 0-2 2v2a1 1 0 0 0 1 1h1v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9h1a1 1 0 0 0 1-1V6a2 2 0 0 0-2-2Zm-1 14H5V9h14v9ZM20 7H4V6h16v1Zm-5 5H9a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2Z"/></svg>'
  };

  function loadArchived() {
    if (S.archived) return S.archived;
    let ids = [];
    try {
      ids = JSON.parse(localStorage.getItem(ARCHIVE_READ_KEY) || '[]');
    } catch (e) {
      ids = [];
    }
    S.archived = new Set(Array.isArray(ids) ? ids.map(String) : []);
    return S.archived;
  }

  function saveArchived() {
    try {
      localStorage.setItem(ARCHIVE_READ_KEY, JSON.stringify([...loadArchived()]));
    } catch (e) {
      /* 存不了就只在本次生效 */
    }
  }

  /** floorId → 幕号 的排序表 */
  function floorRows() {
    if (S.floorRows) return S.floorRows;
    S.floorRows = [...S.chapters.values()]
      .filter((c) => c.floorId)
      .map((c) => ({ floor: Number(c.floorId), order: c.order }))
      .sort((a, b) => a.floor - b.floor);
    return S.floorRows;
  }

  /** 关联剧情位置：楼层号不大于该条目的最后一幕；没有 floorId 时退回 meta 的「第 N 幕」 */
  function entryPos(a) {
    const f = Number(a.floorId);
    if (Number.isFinite(f)) {
      let pos = 0;
      for (const r of floorRows()) {
        if (r.floor <= f && r.order > pos) pos = r.order;
      }
      if (pos) return pos;
    }
    const m = /第\s*(\d+)\s*幕/.exec(a.meta || '');
    return m ? Number(m[1]) : 0;
  }

  function archiveStatus(a) {
    if (loadArchived().has(String(a.id))) return 'archived';
    const far = S.farthest || DEATH.loadFarthest();
    return entryPos(a) <= far ? 'unlocked' : 'locked';
  }

  function arcCardHTML(kind, label, n, on) {
    return (
      '<button type="button" class="arc-card' + (on ? ' on' : '') + '" data-kind="' + kind + '">' +
      '<span class="arc-face arc-front">' +
      '<span class="arc-head">' +
      '<span class="arc-code">' + ARC_CODES[kind] + '</span>' +
      '<span class="arc-k">' + label + '</span>' +
      '</span>' +
      '<span class="arc-foot">' +
      '<span class="arc-num">' + n + '</span>' +
      '<span class="arc-ico">' + ARC_ICON[kind] + '</span>' +
      '</span>' +
      '</span>' +
      '</button>'
    );
  }

  function arcItemHTML(a) {
    const archived = archiveStatus(a) === 'archived';
    const ph = a.placeholder ? '<span class="ph">占位</span>' : '';
    const quote = a.quote ? '<blockquote>' + esc(a.quote) + '</blockquote>' : '';
    const body = a.reply || a.description || '';
    const url = a.url ? '<div class="arc-url"><small>原始链接：' + esc(a.url) + '</small></div>' : '';
    // 标题并入 meta 行，替换原来那串「第 N 幕 · 时间」里的标题部分，日期时间仍留在同一行
    const metaText = a.meta || '';
    const titleText = a.title || '';
    const stamp = titleText && metaText.indexOf(titleText) === 0
      ? metaText.slice(titleText.length).trim()
      : metaText;
    // 原话直接展开，和最早的档案一致；已解锁的条目点一下就算读过（转已归档）
    return (
      '<div class="card arc-item' + (archived ? ' open' : '') + '" data-floor="' + esc(a.floorId || '') + '" data-id="' + esc(a.id) + '">' +
      '<div class="arc-meta"><span class="arc-meta-head">' +
      '<span class="arc-title">' + ph + esc(titleText || '内容不详') + '</span>' +
      (stamp ? '<small>' + esc(stamp) + '</small>' : '') +
      '</span>' +
      '<span class="arc-tag">' + (archived ? '已归档' : '未读') + '</span></div>' +
      quote + (body ? '<div class="reply">' + esc(body) + '</div>' : '') + url +
      '</div>'
    );
  }

  /** 单栏的正文：三张状态卡 + 该状态下的列表 */
  function archiveBuckets(tab) {
    const list = (S.archive && S.archive.tabs && S.archive.tabs[tab]) || [];
    const buckets = { locked: [], unlocked: [], archived: [] };
    list.forEach((a) => buckets[archiveStatus(a)].push(a));
    return { list, buckets };
  }

  function archiveCardsHTML(tab) {
    const { buckets } = archiveBuckets(tab);
    return (
      '<div class="arc-cards">' +
      ARC_KINDS.map(([k, label]) => arcCardHTML(k, label, buckets[k].length, k === arcKind)).join('') +
      '</div>'
    );
  }

  /** 邮票芯中央的星徽：同心圆 + 四角星 + 斜十字，纯 SVG，不引素材 */
  const STAMP_ART =
    '<svg class="stamp-art" viewBox="0 0 120 120" preserveAspectRatio="xMidYMid meet" aria-hidden="true">' +
    '<g fill="none" stroke="currentColor" stroke-width=".75">' +
    '<circle cx="60" cy="60" r="46" stroke-dasharray="1.5 4" opacity=".72"/>' +
    '<circle cx="60" cy="60" r="46" stroke-dasharray="86 203" transform="rotate(-24 60 60)" opacity=".95"/>' +
    '<circle cx="60" cy="60" r="46" stroke-dasharray="104 185" transform="rotate(96 60 60)" opacity=".95"/>' +
    '<circle cx="60" cy="60" r="30" opacity=".9"/>' +
    '<line x1="20" y1="20" x2="100" y2="100" stroke-width=".5" opacity=".5"/>' +
    '<line x1="100" y1="20" x2="20" y2="100" stroke-width=".5" opacity=".5"/>' +
    '</g>' +
    '<path d="M60 33.5 64.2 55.8 86.5 60 64.2 64.2 60 86.5 55.8 64.2 33.5 60 55.8 55.8Z" fill="currentColor"/>' +
    '<circle cx="27" cy="45" r="1.5" fill="currentColor"/>' +
    '<circle cx="93" cy="75" r="1.5" fill="currentColor"/>' +
    '<circle cx="76" cy="30" r="1" fill="currentColor" opacity=".8"/>' +
    '</svg>';

  /** 纪念资料：邮票卡（翻转结构仍是 Uiverse.io by ElSombrero2）——正面是邮品版面，背面是条目详情 */
  function memorialCardHTML(a) {
    const meta = [a.type, a.status].filter(Boolean).map(esc).join(' · ');
    const badge = meta ? '<span class="mem-badge">' + meta + '</span>' : '';
    const desc = a.description ? '<div class="mem-desc">' + esc(a.description) + '</div>' : '';
    const url = a.url ? '<div class="mem-footer">' + esc(a.url) + '</div>' : '';
    return (
      '<div class="mem-card">' +
      '<div class="mem-content">' +
      '<div class="mem-back">' +
      '<div class="mem-back-content">' +
      '<div class="stamp-head">' +
      '<div class="stamp-head-l">' +
      '<span class="stamp-kicker">CELESTIAL EDITION</span>' +
      '<span class="stamp-title">' + esc(a.title || '内容不详') + '</span>' +
      badge +
      '</div>' +
      '<div class="stamp-head-r">' +
      '<span class="stamp-denom"><svg class="stamp-star" viewBox="0 0 12 12" aria-hidden="true">' +
      '<path d="M6 0l1.16 4.84L12 6 7.16 7.16 6 12 4.84 7.16 0 6l4.84-1.16Z"/></svg>200</span>' +
      '<span class="stamp-foil-note">GOLD FOIL</span>' +
      '</div>' +
      '</div>' +
      STAMP_ART +
      '<div class="stamp-foot"><span>OBSERVATORY SERIES</span><span>AU · 999.9</span></div>' +
      '</div>' +
      '</div>' +
      '<div class="mem-front">' +
      '<div class="mem-front-content">' +
      badge +
      '<div class="mem-desc-box">' +
      '<div class="mem-title">' + esc(a.title || '内容不详') + '</div>' +
      desc + url +
      '</div>' +
      memorialPostmarkHTML() +
      '</div>' +
      '</div>' +
      '</div>' +
      '</div>'
    );
  }

  /** 背面的邮戳图案：日戳 + 波浪核销线，照参考稿的 SVG 搬成静态图（不带点击、不带动画） */
  let memPostmarkSeq = 0;
  function memorialPostmarkHTML() {
    const n = ++memPostmarkSeq;
    return (
      '<div class="mem-postmark" aria-hidden="true">' +
      '<svg viewBox="0 0 210 120" focusable="false">' +
      '<circle cx="60" cy="60" r="46" fill="none" stroke="currentColor" stroke-width="2.4" stroke-dasharray="140 4 95 3"/>' +
      '<circle cx="60" cy="60" r="38" fill="none" stroke="currentColor" stroke-width="1.1"/>' +
      '<defs>' +
      '<path id="pm-top-' + n + '" d="M 28,60 A 32,32 0 1,1 92,60"/>' +
      '<path id="pm-bot-' + n + '" d="M 92,62 A 32,32 0 1,1 28,62"/>' +
      '</defs>' +
      '<text font-size="8.5" font-weight="bold" letter-spacing="2" fill="currentColor">' +
      '<textPath href="#pm-top-' + n + '" startOffset="50%" text-anchor="middle">TOKYO CENTRAL</textPath>' +
      '</text>' +
      '<text font-size="7.5" letter-spacing="1.5" fill="currentColor">' +
      '<textPath href="#pm-bot-' + n + '" startOffset="50%" text-anchor="middle">★ POSTES ★</textPath>' +
      '</text>' +
      '<line x1="23" y1="51" x2="97" y2="51" stroke="currentColor" stroke-width="1.1"/>' +
      '<text x="60" y="63" text-anchor="middle" font-size="9.5" font-weight="bold" letter-spacing="0.8" fill="currentColor">22 NOV 2026</text>' +
      '<line x1="23" y1="69" x2="97" y2="69" stroke="currentColor" stroke-width="1.1"/>' +
      '<g stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round">' +
      '<path d="M 108 42 Q 124 34, 140 42 T 172 42 T 202 42"/>' +
      '<path d="M 111 54 Q 127 46, 143 54 T 175 54 T 205 54"/>' +
      '<path d="M 111 66 Q 127 58, 143 66 T 175 66 T 205 66"/>' +
      '<path d="M 108 78 Q 124 70, 140 78 T 172 78 T 202 78"/>' +
      '</g>' +
      '</svg>' +
      '</div>'
    );
  }

  function memorialEmptyHTML() {
    return (
      '<div class="mem-grid">' +
      memorialCardHTML({ title: '纪念资料尚未导入', description: '原图、出处与状态会在导入后出现在这里。' }) +
      '</div>'
    );
  }

  /** 纪念资料数量少，不套三态：整栏直接铺卡 */
  function memorialListHTML() {
    const list = (S.archive && S.archive.tabs && S.archive.tabs.memorial) || [];
    if (!list.length) return memorialEmptyHTML();
    return '<div class="mem-grid">' + list.map(memorialCardHTML).join('') + '</div>';
  }

  function archiveListHTML(tab) {
    const { list, buckets } = archiveBuckets(tab);
    if (tab === 'memorial') return memorialListHTML();
    if (!list.length) return '<div class="card"><small>暂无条目。</small></div>';
    if (arcKind === 'locked') {
      return (
        '<div class="arc-note">还有 <b>' + buckets.locked.length + '</b> 条尚未解锁。<br>' +
        '已抵达第 ' + (S.farthest || 0) + ' 幕，剧情推进到更远处时会自动解锁。</div>'
      );
    }
    if (buckets[arcKind].length) return buckets[arcKind].map(arcItemHTML).join('');
    return '<div class="arc-note">' + (arcKind === 'unlocked' ? '这一栏暂时没有待读条目。' : '这一栏还没有读过任何条目。') + '</div>';
  }

  function archiveBody(tab) {
    // 纪念资料不套三态，直接铺卡
    if (tab === 'memorial') {
      return '<div class="arc-list">' + memorialListHTML() + '</div>';
    }
    const { list } = archiveBuckets(tab);
    return (
      archiveCardsHTML(tab) +
      '<div class="arc-sub"><small>共 ' + list.length + ' 条 · 历史最远第 ' + (S.farthest || 0) + ' 幕</small></div>' +
      '<div class="arc-list">' + archiveListHTML(tab) + '</div>'
    );
  }

  /* ---------------- 三声界面音效已搬到 js/audio.js ----------------
     状态卡按动（arc-card-press.wav 0.35）、翻页（page-turn.wav 0.5）、
     抽屉头两颗键（switch-press.wav 0.4）连同各自的单实例兜底一起搬到了 js/audio.js：
       AUDIO.arcPress.play() / AUDIO.pageTurn.play() / AUDIO.switchPress.play()
     静音仍走同一出口（原来读 DICE.isMuted，现在读 AUDIO.isMuted），
     被自动播放策略拦下或素材缺失时依旧静默失败，界面照常。 */

  /** 卡片点击只切状态、不重绘卡片：选中的那张由 CSS 固定在正面 */
  function bindArchiveBody(tab) {
    const cards = [...sbody.querySelectorAll('.arc-card')];
    cards.forEach((b) => {
      b.addEventListener('click', () => {
        AUDIO.arcPress.play(); // 按动即响：点同一张、点没切换状态的那张，也是连点连响
        const changed = arcKind !== b.dataset.kind;
        arcKind = b.dataset.kind;
        if (arcKind === 'unlocked') arcViewedTabs.add(tab); // 点开过才允许关抽屉时归档
        cards.forEach((c) => c.classList.toggle('on', c === b));
        if (changed) {
          const listEl = sbody.querySelector('.arc-list');
          if (listEl) listEl.innerHTML = archiveListHTML(tab);
        }
      });
    });
  }

  async function openArchive(targetTab) {
    await ensureArchive();
    S.farthest = DEATH.loadFarthest();
    loadArchived();
    openSheet('馆藏室', ARCHIVE_TABS, (k) => {
      sbody.innerHTML = archiveBody(k);
      bindArchiveBody(k);
    });
    const tabBtn = [...($('#tabs').children || [])].find(
      (b) => b.textContent === (ARCHIVE_TABS.find((t) => t[0] === targetTab) || [])[1]
    );
    if (tabBtn) tabBtn.click();
  }

  function jumpToFloor(floorId) {
    const tabs = (S.archive && S.archive.tabs) || {};
    let foundTab = null;
    let found = null;
    for (const [k] of ARCHIVE_TABS) {
      const hit = (tabs[k] || []).find((a) => String(a.floorId) === String(floorId));
      if (hit) {
        foundTab = k;
        found = hit;
        break;
      }
    }
    if (found) {
      loadArchived().add(String(found.id)); // 点开原话＝读过
      saveArchived();
      arcKind = 'archived';
    }
    openArchive(foundTab || 'note');
    setTimeout(() => {
      const card = sbody.querySelector('[data-floor="' + floorId + '"]');
      if (card) {
        card.classList.add('target');
        card.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }, 260);
  }

  /* ---------------- dock 入口锁：转场与死亡演出期间禁用 ----------------
     两个窗口：选项转场（choose → 下一幕落定，时长由 nm:choose-start 的
     detail.holdMs 带出，不在这里硬编码）；死亡演出（showDeath → 死亡盒
     落定，由 DEATH.isPerforming() 判定）。到点解锁时死亡演出未结束则
     继续按住。硬守卫在 rewindTo / slotRestore 收口，按钮上的 disabled
     只是视觉提示——死亡盒自带的「打开幕索引」不走 dock，不受影响。 */
  let dockHoldUntil = 0;
  let dockReleaseTimer = 0;

  function transitionBusy() {
    if (dockHoldUntil > performance.now()) return true;
    return !!(window.DEATH && typeof window.DEATH.isPerforming === 'function' && window.DEATH.isPerforming());
  }

  function syncDockDisabled() {
    const busy = transitionBusy();
    const bIdx = $('#bIdx');
    const bArc = $('#bArc');
    if (bIdx) bIdx.disabled = busy;
    if (bArc) bArc.disabled = busy;
  }

  function dockRelease() {
    dockReleaseTimer = 0;
    if (dockHoldUntil > performance.now()) {
      dockReleaseTimer = setTimeout(dockRelease, dockHoldUntil - performance.now());
      return;
    }
    if (transitionBusy()) {
      // 死亡演出未落定：继续按住，等 isPerforming 翻回 false
      dockReleaseTimer = setTimeout(dockRelease, 400);
      return;
    }
    dockHoldUntil = 0;
    syncDockDisabled();
  }

  function holdDock(ms) {
    const until = performance.now() + Math.max(0, Number(ms) || 0);
    if (until > dockHoldUntil) dockHoldUntil = until;
    syncDockDisabled();
    if (!dockReleaseTimer) dockReleaseTimer = setTimeout(dockRelease, Math.max(0, dockHoldUntil - performance.now()));
  }

  document.addEventListener('nm:choose-start', (e) => {
    holdDock((e && e.detail && e.detail.holdMs) || 2400);
  });
  document.addEventListener('nm:death-start', () => {
    syncDockDisabled(); // 立刻出视觉禁用；释放由 dockRelease 轮询接管
    if (!dockReleaseTimer) dockReleaseTimer = setTimeout(dockRelease, 400);
  });

  /* ---------------- 启动 ---------------- */

  const MUTE_KEY = 'novel-memorial:muted';

  function applyMute(muted) {
    const btn = $('#sndBtn');
    if (btn) {
      btn.classList.toggle('muted', muted);
      btn.setAttribute('aria-pressed', muted ? 'true' : 'false');
      btn.setAttribute('aria-label', muted ? '开启音效' : '关闭音效');
    }
    /* 音频分发全部收进 AUDIO.setMuted(flag)：骰子 / 结果 / 铺底 / BGM / 小队 / 海豚 /
       死亡耳鸣都在那一个出口里按搬迁前的同一顺序处理；按钮 UI 与 localStorage 留在本文件。 */
    AUDIO.setMuted(muted);
  }


  function initMute() {
    let muted = false;
    try {
      muted = localStorage.getItem(MUTE_KEY) === '1';
    } catch (e) {
      muted = false;
    }
    applyMute(muted);
    const btn = $('#sndBtn');
    if (btn) {
      btn.addEventListener('click', () => {
        const next = !AUDIO.isMuted();
        applyMute(next);
        try {
          localStorage.setItem(MUTE_KEY, next ? '1' : '0');
        } catch (e) {
          /* 存不了就只在本次生效 */
        }
      });
    }
  }

  /* 按钮动效保护（移动端）：面板会立刻盖住按钮，业务晚 600ms 再执行，让按动效播完。
     只拦按钮/[role=button] 的真实点击；程序触发的 click、非按钮、其他事件原样放行。 */
  (function pressDelay() {
    if (window.__pressDelayOn) return;
    window.__pressDelayOn = true;
    document.addEventListener('click', function (e) {
      if (!e.isTrusted || e.__pd) return;
      var t = e.target && e.target.closest ? e.target.closest('button, [role="button"]') : null;
      if (!t || t.disabled) return;
      e.preventDefault();
      e.stopPropagation();
      setTimeout(function () {
        var ev;
        try {
          ev = new MouseEvent('click', { bubbles: true, cancelable: true });
        } catch (err) {
          ev = document.createEvent('MouseEvents');
          ev.initEvent('click', true, true);
        }
        ev.__pd = true;
        t.dispatchEvent(ev);
      }, 600);
    }, true);
  })();

  function bindUI() {
    // 关闭键：三条线点成叉，动画走完再关抽屉
    const sxBox = $('#sx') && $('#sx').querySelector('input');
    if (sxBox) {
      sxBox.addEventListener('change', () => {
        if (!sxBox.checked) return;
        // 动效保护：等三条线→叉的动画播完再关抽屉
        setTimeout(() => {
          AUDIO.switchPress.play(); // OUT：收起抽屉的这一下
          closeSheet();
          setTimeout(() => {
            sxBox.checked = false; // 收起后复位，下次打开仍是三条线
          }, 450);
        }, 600);
      });
    }
    // SET：记忆锚点的按动音。加载/打开归 anchors/entry.js，这里只补声音，不改它的状态机
    const bAnchor = $('#bAnchor');
    if (bAnchor) bAnchor.addEventListener('click', function () { AUDIO.switchPress.play(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeSheet();
    });
    // 点抽屉外面任意位置关闭（手机端更顺手）；底部入口和静音键不算“外面”
    // 用 composedPath 判断：抽屉里的列表会被重绘，事件冒泡到 document 时 target 可能已经脱离 DOM
    document.addEventListener('click', (e) => {
      if (!sheet.classList.contains('open')) return;
      // 打开抽屉的那一次点击不要顺手把它关掉（死亡页的「打开幕索引」就在 #flow 里）
      if (performance.now() - sheetOpenedAt < 350) return;
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
      if (path.indexOf(sheet) >= 0) return;
      if (path.some((n) => n && (n.id === 'sndBtn' || (n.classList && n.classList.contains('dock'))))) return;
      closeSheet();
    });
    initMute();
    // 幕索引列表滚动 → 计数器跟随（滚动事件很密，queueCountSync 内部按帧合并）
    if (sbody) sbody.addEventListener('scroll', queueCountSync, { passive: true });
    window.addEventListener('resize', queueCountSync);
    // 页面切回前台时补一次：隐藏期间浏览器可能不发 rAF，不能让数字停在旧值
    document.addEventListener('visibilitychange', queueCountSync);
    // 失血特效：由 dice.js 的计数派发，这里只负责画面
    document.addEventListener('nm:bleed', runBleedVeil);
    document.addEventListener('nm:bleed-end', stopBleedVeil);
    $('#bIdx').addEventListener('click', () => {
      if (transitionBusy()) return;
      openIndex();
    });
    $('#bArc').addEventListener('click', async () => {
      if (transitionBusy()) return;
      await ensureArchive();
      openArchive('note');
    });
  }

  async function boot() {
    try {
      startBootMoons();
      await bootStep('环境检查', async () => {
        if (!window.DICE || typeof window.DICE.perform !== 'function') {
          throw new Error('dice.js 未就绪');
        }
      });

      await bootStep('场景准备', async () => {
        S.index = await loadData('data/index.json');
        if (!S.index || !Array.isArray(S.index.parts) || !S.index.parts.length) {
          throw new Error('index.json 里没有 parts');
        }
        // 场景/天气静态配置（可缺省：缺省时场景回落公路、天气回落落灰，不影响启动）
        try {
          S.scenes = await loadData('data/' + (S.index.dataset || 'demo') + '/scenes.json');
        } catch (e) {
          S.scenes = null;
        }
      });

      await bootStep('资源加载', async () => {
        // 首屏带宽让给正文：ambient 改 boot 完成后再拉，不在这里预热（审计 P2）
        for (const part of S.index.parts) {
          const rows = await loadData('data/' + part);
          for (const c of rows) {
            if (S.chapters.has(c.id)) continue;
            S.chapters.set(c.id, c);
            S.order.push(c.id);
          }
        }
        S.nodes = await loadData('data/' + S.index.nodeFile);
      });

      await bootStep('核验资源完整性', async () => {
        if (!S.order.length) throw new Error('没有读到任何正文');
        for (const n of S.nodes) {
          if (n.afterChapter && !S.chapters.has(n.afterChapter)) {
            throw new Error('判定点指向了不存在的幕：' + n.afterChapter);
          }
          for (const o of n.options || []) {
            const g = o.goto;
            if (g && g !== '@end' && g !== '@death' && !S.chapters.has(g)) {
              throw new Error('选项落点不存在：' + g);
            }
          }
        }
      });

      await bootStep('进入故事', async () => {
        S.farthest = DEATH.loadFarthest(); // 历史最远幕（死亡结算写入）
        loadArchived(); // 已归档条目（永久）
        // 场景可替换：每次挂载后重挂四层素材，避免第二个场景拿不到 ASSETS.scene
        document.addEventListener('stage:mount', applySceneAssets);
        applyAssets();
        buildScene();
        bindUI();
        const saved = loadState();
        if (saved && saved.appended.length) {
          TEXT.replay(saved);
        } else {
          TEXT.chain(S.order[0]);
        }
      });
    } catch (e) {
      fatal(e);
      return;
    }

    if (location.search.indexOf('digest=1') >= 0) {
      await ensureArchive();
      window.__DIGEST__ = fnv1a(
        JSON.stringify({
          index: S.index,
          chapters: [...S.chapters.values()],
          nodes: S.nodes,
          archive: S.archive
        })
      );
      window.__LOADMODE__ = location.protocol === 'file:' ? 'mirror' : 'fetch';
    }

    await finishBoot();

    // 启动完成后再预取非必需资源，不占启动时间（审计 P2：ambient + 短音效预解码都在这里）
    setTimeout(() => {
      AUDIO.bed.preload();
      AUDIO.bed.start();
      /* 预热清单内容一字未改：小队音 / 状态卡 / 翻页 / 开关 / 死亡耳鸣 */
      AUDIO.sfx.warm([
        'assets/audio/squad-change.m4a',
        'assets/audio/arc-card-press.m4a',
        'assets/audio/page-turn.m4a',
        'assets/audio/switch-press.m4a',
        'assets/audio/death-tinnitus.m4a'
      ]);
      ensureBridge();
      ensureDeaths();
      ensureArchive();
    }, 300);
  }

  /* 死亡模块（js/death.js）的上下文注入：本文件只交出引用，不交出控制权。
     init 必须早于 boot——boot 里会按存档恢复死亡态（DEATH.show）。 */
  DEATH.init({
    S,
    flow,
    read,
    esc,
    openIndex,
    saveState,
    stopBleedVeil
  });

  /* 阅读区模块（js/text.js）的上下文注入：只交出引用，不交出控制权。
     init 必须早于 boot——boot 里会按存档恢复已读的幕（TEXT.replay）。
     「直达最末」的按钮创建、滚动监听与 180ms 特效感知循环在 init 里一并注册，
     本文件不再重复挂一份。 */
  TEXT.init({
    S,
    ASSETS,
    esc,
    saveState,
    syncPlace,
    ensureBridge,
    ensureDeaths
  });

  /* 原生滚动条记位：与文本区共用同一次滚动事件，syncToEnd 已由 TEXT 自己监听（rAF 节流，审计 P0.2）。
     180ms 轮询与 900ms --sbw 死代码已删（全仓无消费者）。 */
  let railRaf = 0;
  function requestRail() {
    if (railRaf) return;
    railRaf = requestAnimationFrame(() => {
      railRaf = 0;
      syncRail();
      showRailBar();
    });
  }
  document.addEventListener('scroll', requestRail, { passive: true, capture: true });
  /* 尺寸变化：墨条位置重算（--sbw 死代码已删，原来挂在两个 resize 监听上，合并成一条） */
  window.addEventListener('resize', requestRail, { passive: true });

  /* 简易拖动条：原生滚动条隐形但保留占位（仍然可以拖），右缘只画一条 2px 直角墨条。
     抽屉打开时跟 #sbody 走，其余时间跟 #read 走；滚动、抽屉开关、尺寸变化都会重算。 */
  let sbRailEl = null;
  function sbRail() {
    if (sbRailEl && sbRailEl.isConnected) return sbRailEl;
    const el = document.createElement('div');
    el.id = 'sbRail';
    el.innerHTML = '<i></i>';
    document.body.appendChild(el);
    sbRailEl = el;
    bindRailDrag(el);
    return el;
  }

  /* 测试版拖拽：滑块加宽给手指抓；捕获失败时退回 window 监听，保证触摸拖动不断线 */
  function bindRailDrag(el) {
    const bar = el.firstElementChild;
    bar.addEventListener('pointerdown', (e) => {
      const sc = sheet.classList.contains('open') ? document.getElementById('sbody') : read;
      const over = sc.scrollHeight - sc.clientHeight;
      if (over <= 0) return;
      e.preventDefault();
      const id = e.pointerId;
      try { bar.setPointerCapture(id); } catch (err) { /* 不支持就退回 window 监听 */ }
      const thumbH = bar.offsetHeight || 56;
      const trackH = (sc.getBoundingClientRect().height || 0) - thumbH;
      if (trackH <= 0) return;
      const startY = e.clientY;
      const startTop = sc.scrollTop;
      const move = (ev) => {
        if (ev.pointerId !== undefined && ev.pointerId !== id) return;
        sc.scrollTop = startTop + ((ev.clientY - startY) / trackH) * over;
      };
      const up = (ev) => {
        if (ev && ev.pointerId !== undefined && ev.pointerId !== id) return;
        bar.removeEventListener('pointermove', move);
        bar.removeEventListener('pointerup', up);
        bar.removeEventListener('pointercancel', up);
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
      };
      bar.addEventListener('pointermove', move);
      bar.addEventListener('pointerup', up);
      bar.addEventListener('pointercancel', up);
      window.addEventListener('pointermove', move, { passive: true });
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
  }

  function syncRail() {
    const el = sbRail();
    const sc = sheet.classList.contains('open') ? document.getElementById('sbody') : read;
    const r = sc.getBoundingClientRect();
    const over = sc.scrollHeight - sc.clientHeight;
    if (!r.height || over <= 8) {
      el.classList.remove('on');
      return;
    }
    el.classList.add('on');
    el.style.top = r.top + 'px';
    el.style.height = r.height + 'px';
    const h = r.height;
    const thumb = Math.min(h, Math.max(56, (h * h) / sc.scrollHeight));
    const bar = el.firstElementChild;
    bar.style.height = thumb + 'px';
    // 滑块位移走 transform（合成器线程），不再写 top 触发重排（审计 P0.2）
    bar.style.transform = 'translateY(' + (sc.scrollTop / over) * (h - thumb) + 'px)';
  }

  /* 滑块的动态显隐：滚动即显现（160ms 渐显，位置与尺寸照旧由 syncRail 给），
     停手 900ms 后淡出；淡出途中又滚了就直接恢复显示并重新计时。 */
  const RAIL_HIDE_MS = 900;
  let railHideTimer = 0;
  function showRailBar() {
    const el = sbRail();
    if (!el.classList.contains('on')) return;   // 没得滚的时候不用显示
    clearTimeout(railHideTimer);
    el.style.setProperty('--sb-fade', '160ms');
    el.classList.add('vis');
    railHideTimer = setTimeout(() => {
      railHideTimer = 0;
      el.style.setProperty('--sb-fade', '320ms');   // 淡出比渐显慢一点，收得更安静
      el.classList.remove('vis');
    }, RAIL_HIDE_MS);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
