/**
 * TEXT · 阅读区（原 js/app.js「阅读流 / 长文本折叠 / 选项 / 跳过 / 终局」整块搬出）
 *
 * 职责：
 *   1. 阅读流渲染（chapterTitle / appendChapter / chain / addContinue）
 *   2. 长文本折叠与「直达最末」（flowSections / foldBarEl / applyFold / toEndEl / fxBusy / syncToEnd）
 *   3. 选项与叙述块（evidenceHTML / openOptions / bridgeHTML / appendBridgeTail / choose / 等待层）
 *   4. 跳过状态推导（deriveSkipped / markSkipped）
 *   5. 终局（showEnd）与存档重放（replay）
 *   6. 转场开始时派发 nm:choose-start（detail.holdMs＝盖住整条转场链的最坏时长，
 *      app.js 据此在转场期间禁用 dock 入口；重选 / 回溯的硬守卫在 app.js 收口）
 *
 * 依赖方向单一：本模块不引用 app.js 的任何局部量，全部由 TEXT.init(ctx) 注入：
 *   ctx.S             主状态对象（读写 S.read / skipped / appended / node / finished / endKind …）
 *   ctx.ASSETS        素材接口（只用 ASSETS.ornament）
 *   ctx.esc           转义
 *   ctx.saveState     落存档
 *   ctx.syncPlace     刷新左栏地点与小队（属场景侧，不搬）
 *   ctx.ensureBridge / ctx.ensureDeaths  按下选项时的按需拉取
 * 全局依赖：window.DICE、window.DEATH（与搬运前一致，未改成注入）
 *
 * 契约：index.html 里排在 js/app.js 之前；app.js 在 IIFE 末尾调 TEXT.init()。
 */
(function () {
  'use strict';

  let S = null;
  let ASSETS = null;
  let esc = null;
  let saveState = null;
  let syncPlace = null;
  let ensureBridge = null;
  let ensureDeaths = null;

  const $ = (s) => document.querySelector(s);
  const flow = $('#flow');
  const read = $('#read');

  function init(c) {
    if (!c) return;
    S = c.S;
    ASSETS = c.ASSETS;
    esc = c.esc;
    saveState = c.saveState;
    syncPlace = c.syncPlace;
    ensureBridge = c.ensureBridge;
    ensureDeaths = c.ensureDeaths;
    mountToEnd();
  }

  /* ---------------- 存档重放 ---------------- */

  /** 按存档把已经读过的幕重新铺回页面，最后停在上次的位置 */
  function replay(st) {
    st.appended.forEach((id) => {
      const c = S.chapters.get(id);
      if (c) appendChapter(c, false, null, true);
    });
    st.read.forEach((id) => S.read.add(id));
    st.skipped.forEach((id) => S.skipped.add(id));

    const lastId = st.appended[st.appended.length - 1];
    const c = S.chapters.get(lastId);
    if (!c) return;
    syncPlace(c);

    // 上次停在结束页，就把它恢复出来；幕索引仍可重选
    if (st.end === 'dead') return DEATH.show();
    if (st.end === 'end') return showEnd();

    const node = S.nodes.find((n) => n.afterChapter === lastId);
    if (node) {
      openOptions(node); // 上次停在选项上：直接把这一轮的选择重新摆出来
    } else {
      addContinue(c);
    }
    scrollToNew(c && flow.querySelector('section[data-id="' + lastId + '"]'));
  }

  /**
   * 启封存档：把阅读区与阅读状态整体退回到某一槽记录的那一刻。
   * 与 replay 的分工——replay 只负责「按存档铺回」，restore 负责先清场：
   *   - 已渲染的幕、选项块、叙述块、结束页全部摘掉（只动 #flow 的子节点）
   *   - 死亡/结束的残留（覆盖层、钉屏留白）一并收掉，否则恢复后仍停在死亡态
   *   - S 里属于「这一次阅读」的状态全部归零，runMax 也归零（最远幕由存档的 far 负责）
   * end 有值时交给 replay 内部的终局分支，这里不再补滚动。
   */
  function restore(st, atId) {
    flow.innerHTML = '';
    flow.classList.remove('is-dead');
    ['#deathVeil', '#deathCrt'].forEach((sel) => {
      const el = document.querySelector(sel);
      if (!el) return;
      if (el.replaceChildren) el.replaceChildren();
      else el.textContent = '';
      el.classList.remove('on');
    });
    if (window.DEATH && typeof window.DEATH.clear === 'function') window.DEATH.clear();
    hideWaiting();

    S.read.clear();
    S.skipped.clear();
    S.appended.clear();
    S.node = null;
    S.finished = false;
    S.endKind = null;
    S.runMax = 0;
    foldOpen = false;

    replay(st);
    if (st.end) return; // 死亡 / 结束页由 replay 接手，落点不在这里
    const sec = atId ? flow.querySelector('section[data-id="' + atId + '"]') : null;
    scrollToNew(sec || flow.lastElementChild);
  }

  /* ---------------- 阅读流 ---------------- */

  /**
   * 幕标题默认取原作的路线摘要；如果这一幕是玩家用跳过路线进来的，
   * 标题改显示玩家实际点的那个选项——标题属于读到的这一幕，不属于原作投过票的那一幕。
   */
  function chapterTitle(c, via) {
    if (via && via.route && via.route !== 'taken' && via.label) {
      return String(via.label).trim().slice(0, 24);
    }
    return c.title || '';
  }

  function appendChapter(c, back, via, quiet) {
    const viaOption = via && via.option ? via.option : via;
    S.read.add(c.id);
    S.skipped.delete(c.id);
    S.appended.add(c.id);
    if (c.order > S.runMax) S.runMax = c.order; // 本次抵达的最远幕

    const sec = document.createElement('section');
    sec.className = 'ch' + (back ? ' back' : '') + (quiet ? ' quiet' : '');
    sec.dataset.id = c.id;
    sec.innerHTML =
      '<h2><span>第 ' + c.order + ' 幕</span>' + esc(chapterTitle(c, viaOption)) + '</h2>' +
      (via && via.option ? bridgeHTML(via.option, via.node) : '') +
      (ASSETS.ornament ? '<img class="orn" src="' + ASSETS.ornament + '" alt="">' : '') +
      '<div class="ch-body">' + (c.html || '') + '</div>';
    flow.appendChild(sec);

    // 标题先出，正文延后 150ms 渐入（只做 opacity，不做位移）
    const bodyEl = sec.querySelector('.ch-body');
    if (bodyEl) {
      if (quiet) {
        bodyEl.classList.add('in');
      } else {
        setTimeout(() => bodyEl.classList.add('in'), 150);
      }
    }

    if (!quiet) {
      setTimeout(() => scrollToNew(sec), 150);
      saveState();
    }
    applyFold();
    return sec;
  }

  function chain(id, via) {
    if (!id) return;
    if (id === '@end') return showEnd();
    if (id === '@death') return DEATH.show();

    const c = S.chapters.get(id);
    if (!c) {
      console.warn('[chain] 未知章节', id);
      return;
    }

    appendChapter(c, false, via);
    syncPlace(c);

    const node = S.nodes.find((n) => n.afterChapter === id);
    if (node) {
      openOptions(node);
      return;
    }
    addContinue(c);
  }

  function addContinue(c) {
    const next = c.next;
    if (!next) return; // 先判再建 DOM：没有下文时不必白建一个 .cont
    const wrap = document.createElement('div');
    wrap.className = 'cont';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn';
    btn.textContent = next === '@end' ? '走到结尾 ▼' : '继续 ▼';
    btn.addEventListener('click', () => {
      wrap.remove();
      chain(next);
    });
    wrap.appendChild(btn);
    flow.appendChild(wrap);
    scrollToNew(wrap);
  }

  function scrollToNew(el) {
    setTimeout(() => {
      const target = el || flow.lastElementChild;
      if (!target) return;
      read.scrollTo({ top: Math.max(0, target.offsetTop - 90), behavior: 'smooth' });
    }, 120);
  }

  /* ---------------- 长文本折叠 / 末尾导航 ----------------
     折叠只作用于已经渲染出来的 DOM，不动 S.chapters、存档与幕顺序。
     两个按钮职责各自独立：「加载更多」只把折起来的幕放回来；
     「直达最末」只负责定位到最后一幕（定位前先把没显示的放出来，不要求逐段展开）。
     「直达最末」在有动态特效时自动收起，特效应结束再回来（见 syncToEnd）。 */

  const FOLD_LIMIT = 50;   // 超过这么多幕才开始折叠，默认只留最新这些
  let foldOpen = false;    // 点过「加载更多」后，本次会话不再自动折叠
  let foldBar = null;
  let toEndBtn = null;

  function flowSections() {
    return [...flow.querySelectorAll('section.ch')];
  }

  /** 文本区顶端的「加载更多」：只在真的折叠了文本时出现 */
  function foldBarEl() {
    if (foldBar && foldBar.isConnected) return foldBar;
    const bar = document.createElement('div');
    bar.className = 'fold-more';
    bar.hidden = true;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn';
    btn.textContent = '加载更多';
    btn.addEventListener('click', () => {
      // 展开会把内容顶下去：先记下折叠边界那一幕的位置，展开后按差值补滚动，读者原地不动
      const first = flowSections().find((s) => !s.classList.contains('folded'));
      const before = first ? first.getBoundingClientRect().top : 0;
      foldOpen = true;
      applyFold();
      if (first) read.scrollTop += first.getBoundingClientRect().top - before;
    });
    bar.appendChild(btn);
    flow.insertBefore(bar, flow.firstChild);
    foldBar = bar;
    return bar;
  }

  /** 超过 FOLD_LIMIT 就只留最新那几幕；折起来的是整段子节点（含它们之间的选项块） */
  function applyFold() {
    const bar = foldBarEl();
    const secs = flowSections();
    const over = foldOpen ? 0 : secs.length - FOLD_LIMIT;
    const keepFrom = over > 0 ? secs[over] : null;
    let hiding = !!keepFrom;
    [...flow.children].forEach((el) => {
      if (el === bar) return;
      if (el === keepFrom) hiding = false;
      el.classList.toggle('folded', hiding);
    });
    bar.hidden = !keepFrom;
  }

  /** 直达最末：图标按钮，无文字 */
  function toEndEl() {
    if (toEndBtn && toEndBtn.isConnected) return toEndBtn;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'toEnd';
    btn.title = '直达最末';
    btn.setAttribute('aria-label', '直达最末');
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
      '<path d="M6.5 9.5l5.5 5.2 5.5-5.2" fill="none" stroke="currentColor" ' +
      'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    btn.addEventListener('click', () => {
      foldOpen = true;          // 还有没显示的文本就先放出来，不必逐段展开
      applyFold();
      const secs = flowSections();
      const last = secs[secs.length - 1];
      if (!last) return;
      read.scrollTo({ top: Math.max(0, last.offsetTop - 24), behavior: 'smooth' });
    });
    document.body.appendChild(btn);
    toEndBtn = btn;
    return btn;
  }

  /* 全局动态特效：启动层、骰子滚动、等待层、抽屉、死亡/失血覆盖层。
     #deathVeil 是 index.html 里的常驻空壳，只有装了图层（:not(:empty)）才算特效。 */
  const FX_GLOBAL = '#boot, #tray.on, #loading.on, #sheet.open, #deathVeil:not(:empty), #deathCrt, #bleedVeil';

  /** 文本区的有限动画/过渡（幕淡入、叙述块、结束页、选项出现）也算特效；常驻动画不算。
      热路径优化（审计 P0.2）：不再全子树 getAnimations 遍历，只看顶层标记 + 末两节。
      叠层/潮水兜底：存档叠层开着（#anchorsLayer.open）或潮水层亮着（#tideLayer
      display:block，慢机上 iframe 首帧未到）时一律算特效中直达最末收起来
      不让箭头在转场空档里提前露出来。 */
  function fxBusy() {
    if (S && S.waiting) return true;
    if (document.querySelector(FX_GLOBAL)) return true;
    if (document.querySelector('#anchorsLayer.open')) return true;
    var tide = document.getElementById('tideLayer');
    if (tide && tide.style.display === 'block') return true;
    const anims = flow.getAnimations();
    for (let i = 0; i < anims.length; i += 1) {
      const a = anims[i];
      if (a.playState !== 'running') continue;
      const t = a.effect && a.effect.getTiming ? a.effect.getTiming() : null;
      if (t && t.iterations === Infinity) continue;
      return true;
    }
    const secs = flow.querySelectorAll('section.ch');
    for (let k = Math.max(0, secs.length - 2); k < secs.length; k += 1) {
      const list = secs[k].getAnimations();
      for (let i = 0; i < list.length; i += 1) {
        const a = list[i];
        if (a.playState !== 'running') continue;
        const t = a.effect && a.effect.getTiming ? a.effect.getTiming() : null;
        if (t && t.iterations === Infinity) continue;
        return true;
      }
    }
    return false;
  }

  /** 最新一幕已经进入视口（哪怕底下还留着选项块与底部留白）就算「到头了」：
      按钮的用途是跳到结尾，结尾既然已经在眼前，就不必再挂着 */
  function atLatest(secs, last) {
    const target = last || (secs && secs[secs.length - 1]);
    if (!target) return true;
    return target.offsetTop <= read.scrollTop + read.clientHeight - 60;
  }

  /** 已经在最底部（没有更下面的内容可去）时也不必挂着：留 12px 容差 */
  function atBottom() {
    return read.scrollHeight - read.clientHeight - read.scrollTop <= 12;
  }

  let toEndRaf = 0;
  function syncToEnd() {
    const btn = toEndEl();
    const secs = flowSections();
    btn.hidden = secs.length === 0;
    const last = secs.length ? secs[secs.length - 1] : null;
    // 特效期间、翻到最新一幕、滚到底部，三种情况都收起来；回到上方再淡回
    btn.classList.toggle('fx-off', secs.length > 0 && (fxBusy() || atLatest(secs, last) || atBottom()));
  }
  function requestSyncToEnd() {
    if (toEndRaf) return;
    toEndRaf = requestAnimationFrame(() => {
      toEndRaf = 0;
      syncToEnd();
    });
  }

  /* 末尾导航：按钮常驻，显隐由滚动事件驱动（rAF 合帧，capture，能同时收到 #read 与抽屉 #sbody），
     不再用 180ms 轮询；滚到底的瞬间就收、往回滚立刻回来 */
  function mountToEnd() {
    toEndEl();
    document.addEventListener('scroll', requestSyncToEnd, { passive: true, capture: true });
  }

  /* ---------------- 选项（唯一决定去向） ---------------- */

  const EVIDENCE_LABEL = {
    canon: '原作明说',
    derived: '据解释推演',
    placeholder: '占位 · 无依据'
  };

  function evidenceHTML(ev) {
    const type = (ev && ev.type) || 'placeholder';
    const label = EVIDENCE_LABEL[type] || '未标注';
    const quote = ev && (ev.quote || ev.note);
    let html = '<div class="ev ' + type + '"><span class="badge">提示：' + label + '</span>';
    if (quote) {
      // 原话正文默认收起，点一下在这里展开／再点收起
      html += '<button type="button" class="ev-toggle" aria-expanded="false">查看作者原话</button>';
      html += '<blockquote hidden>' + esc(quote) + '</blockquote>';
    }
    return html + '</div>';
  }

  function openOptions(node) {
    S.node = node;
    const wrap = document.createElement('div');
    wrap.className = 'slip';
    wrap.innerHTML =
      (node.prompt ? '<p class="q">' + esc(node.prompt) + '</p>' : '') +
      '<div class="opts">' +
      (node.options || [])
        .map((o, i) =>
          '<button type="button" data-i="' + i + '">' +
          '<i>' + esc(o.key || 'ABC'[i]) + '</i>' +
          '<span class="ol">' + esc(o.label || '') + '</span></button>')
        .join('') +
      '</div>' +
      evidenceHTML(node.evidence || {});
    flow.appendChild(wrap);

    wrap.querySelectorAll('button[data-i]').forEach((b) => {
      b.addEventListener('click', () => choose(node, Number(b.dataset.i), wrap));
    });
    const toggle = wrap.querySelector('.ev-toggle');
    if (toggle) {
      toggle.addEventListener('click', () => {
        const quote = wrap.querySelector('.ev blockquote');
        if (!quote) return;
        const willOpen = quote.hasAttribute('hidden');
        quote.toggleAttribute('hidden', !willOpen);
        toggle.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
      });
    }

    // 滚动交给 appendChapter：停在幕首先读正文，读到末尾自然看到这一轮的选项

    // 投掷时机在玩家选完之后（见 choose），选项出现时骰子保持静止。
  }

  /**
   * A 类跳过：复述玩家点的选项，再从衔接台词池抽一句，然后接回原作。
   * 抽签只决定台词，不决定路线与落点。
   */
  function bridgeHTML(o, node) {
    if (!o || o.route !== 'bridge') return '';
    const scenes = (S.bridge && S.bridge.scenes) || {};
    const fid = node && node.evidence && node.evidence.sourceFloorId;
    const tags = scenes[fid] || [];
    const pool = (S.bridge && S.bridge.pool) || [];

    // 专用池优先；专用池为空才回落 any；any 不与专用池竞争
    const own = pool.filter((x) => (x.tags || []).some((t) => t !== 'any' && tags.includes(t)));
    const src = own.length ? own : pool.filter((x) => (x.tags || []).includes('any'));
    const picked = src.length ? window.DICE.pick(src) : null;

    const rec = o.recite || '';
    if (!rec && !picked) return '';
    return (
      '<div class="bridge">' +
      (rec ? '<p>' + esc(rec) + '</p>' : '') +
      (picked ? '<p>' + esc(picked.text) + '</p>' : '') +
      '</div>'
    );
  }

  /** 走到结束页时没有下一幕可以挂衔接，直接接在流末尾 */
  function appendBridgeTail(o, node) {
    const html = bridgeHTML(o, node);
    if (!html) return;
    const box = document.createElement('div');
    box.innerHTML = html;
    flow.appendChild(box.firstChild);
  }

  const WAIT_MIN = 500;  // 等待动画 0.5–1 秒随机
  const WAIT_MAX = 1000;
  const ROLL_MS = 900;  // 明骰从起手到落定的时长（与 DICE.perform 的 duration 一致）

  function showWaiting() {
    const el = $('#loading');
    if (!el) return;
    el.classList.add('on');
    el.setAttribute('aria-hidden', 'false');
    S.waiting = true;
  }

  function hideWaiting() {
    const el = $('#loading');
    if (el) {
      el.classList.remove('on');
      el.setAttribute('aria-hidden', 'true');
    }
    S.waiting = false;
  }

  function choose(node, idx, wrap) {
    if (S.finished || S.waiting || wrap.dataset.done === '1') return;
    wrap.dataset.done = '1';

    // 台词池按下需取：点下去先在后台拉，不阻塞演出
    if (S.index) {
      ensureBridge();
      ensureDeaths();
    }
    const o = (node.options || [])[idx];
    if (!o) return;

    // 转场开始：dock 入口锁定交给 app.js（nm:choose-start）。
    // holdMs 盖住 骰子滚动(ROLL_MS) → 等待(≤WAIT_MAX) → 衔接落定(+260) 的整条链；
    // 若派发不可用（极老浏览器），app.js 收口守卫仍然生效。
    try {
      document.dispatchEvent(new CustomEvent('nm:choose-start', {
        detail: { holdMs: ROLL_MS + WAIT_MAX + 260 + 80 }
      }));
    } catch (e) { /* noop */ }

    wrap.querySelectorAll('button[data-i]').forEach((b, i) => {
      b.disabled = true;
      if (i === idx) b.classList.add('chosen');
    });
    S.node = null;

    // fx 只作用于叙述块的外观，与骰子无关
    if (o.text) {
      const t = document.createElement('div');
      t.className = 'text' + (o.fx ? ' fx-' + o.fx : '');
      t.innerHTML = '<p>' + esc(o.text) + '</p>';
      flow.appendChild(t);
    }

    const target = o.goto;
    if (target === '@death') {
      appendBridgeTail(o, node);
      return DEATH.show(); // 这一次的投掷由死亡页统一做（强制失败）
    }

    // 先投掷：骰子立刻开始滚，玩家看到的是「掷骰 → 等结果」
    window.DICE.perform({ allow: node.dice || 'all' });

    // 骰子落定后才转入等待。等待期间不接受第二次点击，
    // 下一幕的数据本来就在内存里，这两秒只是演出。
    setTimeout(() => {
      showWaiting();
      setTimeout(() => {
        hideWaiting();

        // B 类：暗骰。结果不外露，玩家只看到最终剧情
        if (o.route === 'jump' && window.DICE.check() === 'fail') {
          appendBridgeTail(o, node);
          setTimeout(() => DEATH.show(), 260);
          return;
        }

        if (target === '@end') {
          appendBridgeTail(o, node);
          return showEnd();
        }
        if (!target) return;

        markSkipped(node.afterChapter, target);
        // A 类衔接跟着下一幕一起渲染，落在标题下、正文前
        setTimeout(() => chain(target, { option: o, node }), 260);
      }, Math.min(WAIT_MAX, Math.max(WAIT_MIN, window.DICE.waitMs())));
    }, ROLL_MS);
  }

  /* ---------------- 跳过状态：由原作顺序推导 ---------------- */

  /**
   * 原作是线性连载，order 即原帖发布顺序。
   * 从 A 跳到 B 时，凡是 order 落在 (A.order, B.order) 之间的章节即为"被跳过"。
   * 不依赖 next 链——判定点所在章节的 next 通常为空，链会断。
   * 向后跳（B.order <= A.order）不算跳过。
   */
  function deriveSkipped(fromId, targetId) {
    const from = S.chapters.get(fromId);
    const to = S.chapters.get(targetId);
    if (!from || !to) {
      console.warn('[skip] 无法定位章节，跳过状态不标记：', fromId, '→', targetId);
      return [];
    }
    if (to.order <= from.order) return [];
    const out = [];
    S.chapters.forEach((c) => {
      if (c.order > from.order && c.order < to.order) out.push(c.id);
    });
    return out.sort((a, b) => S.chapters.get(a).order - S.chapters.get(b).order);
  }

  function markSkipped(fromId, targetId) {
    deriveSkipped(fromId, targetId).forEach((id) => {
      if (!S.read.has(id)) S.skipped.add(id);
    });
  }

  /* ---------------- 终局 ---------------- */

  function showEnd() {
    S.finished = true;
    S.endKind = 'end';
    const box = document.createElement('div');
    box.className = 'end';
    box.innerHTML =
      '<h3>故事暂时停在这里</h3>' +
      '<p>这里对应原作最后一次更新的位置。原作尚未完结，本作品不补写结局。</p>';
    flow.appendChild(box);
    scrollToNew(box);
    saveState();
  }

  window.TEXT = {
    init,
    replay,
    restore,
    chain,
    appendChapter,
    openOptions,
    applyFold,
    scrollToNew,
    syncToEnd,
    showEnd,
    markSkipped
  };
})();
