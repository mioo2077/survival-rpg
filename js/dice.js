/**
 * 骰子演出层（2d6 · 纯视觉）
 *
 * 它仍然不是判定系统：
 *  - 不决定剧情去向，不修改任何状态，与选项的 fx 字段互不读取
 *  - 结果只写进 #dres 的文字与配色，调用方拿到的点数不得用于任何判断
 *
 * 演出档位（2d6 点数和）：
 *  - 11–12  大成功
 *  - 7–10   成功
 *  - 2–6    失败
 *
 * 允许集（由节点数据声明，见 allow）：
 *  - 'all'      三档都允许（普通路线，默认）
 *  - 'no-crit'  只允许 成功 / 失败（该节点通向原作里的死亡）
 *  - 'fail'     只允许 失败（原作明写主角死亡的落点）
 *
 * 随机数只在这个文件里出现，且只决定骰子停在哪一面 / 落在哪个档位。
 * 触发时机：选项出现时滚一次；骰子不可点击，无手动重滚。
 *
 * 音频不在这里：整套音频（ducking / 短音效池 / 结果音 / 替换轨 / 常驻铺底 / 静音）
 * 已原样搬到 js/audio.js，对外是 window.AUDIO；本模块只留业务调用。
 * window.DICE 上原有的音频键名全部保留为兼容转发（见文件末尾）。
 */
(function () {
  'use strict';

  const PIPS = {
    1: [4],
    2: [0, 8],
    3: [0, 4, 8],
    4: [0, 2, 6, 8],
    5: [0, 2, 4, 6, 8],
    6: [0, 2, 3, 5, 6, 8],
  };

  /** 把 36 种点数组合按档位分组（只分组，不算成功率） */
  const TIERS = (function () {
    const pool = { crit: [], success: [], fail: [] };
    for (let a = 1; a <= 6; a += 1) {
      for (let b = 1; b <= 6; b += 1) {
        const s = a + b;
        if (s >= 11) pool.crit.push([a, b]);
        else if (s >= 7) pool.success.push([a, b]);
        else pool.fail.push([a, b]);
      }
    }
    return pool;
  })();

  const ALLOWED = {
    all: ['crit', 'success', 'fail'],
    'no-crit': ['success', 'fail'],
    fail: ['fail'],
  };

  const TIER_TEXT = { crit: '大成功', success: '成功', fail: '失败' };

  let assets = { shared: {}, a: {}, b: {} };

  /* 连续两次失败就放一段氛围 BGM 的计数：业务判定留在这里，放音走 AUDIO.replace.play() */
  let failStreak = 0;

  /** 每次明骰落定记一次胜负；连续两次失败就放 BGM，然后计数归零 */
  /* ---- 失血：累计三次失败触发一次，持续 3 分钟，期间不累计 ---- */
  const BLEED_FAILS = 3;
  const BLEED_MS = 180000;
  let bleedFails = 0;
  let bleedActive = false;
  let bleedEndAt = 0;
  let bleedTimer = null;

  function startBleed() {
    bleedActive = true;
    bleedFails = 0;
    bleedEndAt = Date.now() + BLEED_MS;
    if (bleedTimer) clearTimeout(bleedTimer);
    bleedTimer = setTimeout(endBleed, BLEED_MS);
    try {
      document.dispatchEvent(new CustomEvent('nm:bleed'));
    } catch (e) {
      /* noop */
    }
  }

  function endBleed() {
    if (!bleedActive) return;
    bleedActive = false;
    bleedFails = 0;
    bleedEndAt = 0;
    if (bleedTimer) {
      clearTimeout(bleedTimer);
      bleedTimer = null;
    }
    try {
      document.dispatchEvent(new CustomEvent('nm:bleed-end'));
    } catch (e) {
      /* noop */
    }
  }

  /** 特效期间一律不累计；结束后由 endBleed 归零重新计数 */
  function noteBleed(tier) {
    if (bleedActive) return; // 特效期间不累计
    if (tier === 'crit') {
      bleedFails = 0; // 大成功清空失败计数，之后重新从 0 累计
      return;
    }
    if (tier !== 'fail') return;
    bleedFails += 1;
    if (bleedFails >= BLEED_FAILS) startBleed();
  }

  function bleedState() {
    return {
      active: bleedActive,
      fails: bleedFails,
      remaining: bleedActive ? Math.max(0, bleedEndAt - Date.now()) : 0
    };
  }

  function noteTier(tier, opts) {
    if (tier === 'fail') {
      failStreak += 1;
    } else {
      failStreak = 0;
    }
    if (failStreak >= 2) {
      failStreak = 0;
      AUDIO.replace.play();
    }
    // 死亡页那次强制失败不计入失血（opts.count === false）
    if (!opts || opts.count !== false) noteBleed(tier);
  }

  let rolling = false;

  function dieEl(which) {
    return document.getElementById('die' + which.toUpperCase());
  }

  function assetsFor(which, n) {
    const own = assets[which] || {};
    if (own[n]) return own[n];
    const shared = assets.shared || {};
    return shared[n] || '';
  }

  /** 渲染某一面；有素材用素材，否则用内置点数 */
  function face(which, n) {
    const el = dieEl(which);
    if (!el) return;
    const src = n ? assetsFor(which, n) : '';
    if (src) {
      el.innerHTML = '<img src="' + src + '" alt="">';
      return;
    }
    if (!n) {
      el.innerHTML = '<b class="q">?</b>';
      return;
    }
    el.innerHTML = [...Array(9)]
      .map((_, i) => '<b class="' + (PIPS[n].includes(i) ? 'p' : '') + '"></b>')
      .join('');
  }

  function setAssets(cfg) {
    assets = { shared: {}, a: {}, b: {} };
    if (!cfg) return;
    if (cfg.shared) assets.shared = cfg.shared;
    if (cfg.a) assets.a = cfg.a;
    if (cfg.b) assets.b = cfg.b;
  }

  function randomFace() {
    return Math.floor(Math.random() * 6) + 1;
  }

  /** 从允许集里抽一个档位，再从该档位的点数组合里抽一对 */
  function drawTier(tiers) {
    const pool = [];
    tiers.forEach((t) => {
      (TIERS[t] || []).forEach((pair) => pool.push({ tier: t, pair }));
    });
    if (!pool.length) return { tier: 'fail', pair: TIERS.fail[0] };
    return pool[Math.floor(Math.random() * pool.length)];
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /**
   * 演出：两颗骰子同时滚动，落点落在允许集内。
   * opts.allow: 'all' | 'no-crit' | 'fail'
   * 返回值仅用于调试与测试观测，调用方不得据此做任何判断。
   */
  async function perform(options) {
    const opts = options || {};
    const tiers = ALLOWED[opts.allow] || ALLOWED.all;
    const tray = document.getElementById('tray');
    const res = document.getElementById('dres');
    if (!tray || rolling) return null;
    rolling = true;

    AUDIO.roll();
    AUDIO.result.warm();
    tray.classList.add('on');
    tray.classList.remove('tier-crit', 'tier-success', 'tier-fail');
    if (res) {
      res.textContent = '';
      res.className = '';
    }
    for (const w of ['a', 'b']) {
      const el = dieEl(w);
      if (el) el.classList.add('roll');
    }

    const spin = setInterval(() => {
      face('a', randomFace());
      face('b', randomFace());
    }, 90);

    await sleep(opts.duration || 900);
    clearInterval(spin);

    const draw = drawTier(tiers);
    const a = draw.pair[0];
    const b = draw.pair[1];
    face('a', a);
    face('b', b);

    for (const w of ['a', 'b']) {
      const el = dieEl(w);
      if (el) el.classList.remove('roll');
    }

    tray.classList.add('tier-' + draw.tier);
    AUDIO.result.play(draw.tier);
    noteTier(draw.tier, opts);
    if (res) {
      res.textContent = TIER_TEXT[draw.tier] || '';
      res.className = 'show tier-' + draw.tier;
    }

    await sleep(700);
    tray.classList.remove('on');
    // 普通路线：结果只是这一下演出，过一会淡出，不留常驻字样
    // 受限路线（no-crit / fail）：留作这条落点的记录，尤其死亡页要一直看得见
    if (res && (opts.allow || 'all') === 'all') {
      setTimeout(() => {
        if (res.textContent === TIER_TEXT[draw.tier]) res.classList.remove('show');
      }, 2200);
    }

    rolling = false;
    return { dice: [a, b], tier: draw.tier, allow: opts.allow || 'all' };
  }

  function reset() {
    face('a', 0);
    face('b', 0);
  }

  /**
   * A 类衔接台词：从候选里随机挑一条，只决定用哪句台词。
   * 与明骰、暗骰都无关。
   */
  function pick(list) {
    if (!list || !list.length) return null;
    return list[Math.floor(Math.random() * list.length)];
  }

  /** 等待动画时长：0.5–1 秒随机 */
  function waitMs() {
    return 500 + Math.floor(Math.random() * 501);
  }

  /**
   * B 类暗骰：三次取一，1 失败，2/3 成功（失败率严格 1/3）。
   * 不产生任何界面输出，不读写明骰状态，结果只返回给调用方决定去向。
   */
  function check() {
    return Math.floor(Math.random() * 3) + 1 === 1 ? 'fail' : 'success';
  }

  window.DICE = {
    face, perform, reset, setAssets, pick, check, waitMs, bleedState, endBleed, TIERS, ALLOWED,
    /* ---- 兼容转发：音频本体已搬到 js/audio.js，键名与签名保持原样，内部转调 AUDIO ---- */
    setMuted: (flag) => AUDIO.setDiceMuted(flag),
    isMuted: () => AUDIO.isMuted(),
    startAmbient: () => AUDIO.bed.start(),
    preloadAmbient: () => AUDIO.bed.preload(),
    ambientState: () => AUDIO.bed.state(),
    duck: (o) => AUDIO.duck(o),
    unduck: (o) => AUDIO.unduck(o),
    audioState: () => AUDIO.state(),
    warmShortSfx: (extra) => AUDIO.sfx.warm(extra),
    playShort: (src, volume) => AUDIO.sfx.play(src, volume),
    unlockAudio: () => AUDIO.unlock()
  };
})();
