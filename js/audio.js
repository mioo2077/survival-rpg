/**
 * AUDIO · 全站音频层（纯搬迁：只改代码住在哪里，不改代码做什么）
 *
 * 本文件由四处原有音频代码原样集中而来，没有新增、删除或重写任何播放逻辑，
 * 所有音量 / 时长 / 间隔 / 步长数值一字未改。来源与行号（搬迁前）：
 *
 *   一、ducking ........................... js/dice.js L57-L113
 *   二、骰子音效与短音效 Web Audio 池 ...... js/dice.js L115-L214
 *   三、结果音（三档） ..................... js/dice.js L216-L247
 *   四、替换轨 bgm-horror .................. js/dice.js L249-L305
 *   五、常驻铺底 ambient ................... js/dice.js L307-L580
 *   六、playResultSfx / allSfx ............. js/dice.js L654-L674
 *   七、静音 setMuted / isMuted ............ js/dice.js L676-L697
 *   八、audioState ......................... js/dice.js L699-L708
 *   九、小队变更音 ......................... js/app.js  L503-L542
 *   十、状态卡 / 翻页 / 抽屉开关 三声 ....... js/app.js  L1572-L1658
 *   十一、死亡耳鸣（3s 延迟 + 3s 渐入） ..... js/death.js L44-L241
 *   十二、海豚循环 + 五枚键音 .............. anchors/audio.js L35-L291
 *
 * 对外只有 window.AUDIO，固定具名键（不做通用 track(id, opts)）：
 *   AUDIO.bed.start() / .preload() / .state()       (= 原 startAmbient / preloadAmbient / ambientState)
 *   AUDIO.replace.play() / .state()                 (= 原 playHorrorBgm)
 *   AUDIO.sfx.play(src, volume) / .warm(list) / .state()
 *   AUDIO.duck(opts) / AUDIO.unduck(opts)
 *   AUDIO.setMuted(flag) / AUDIO.isMuted()
 *   AUDIO.state()                                   (= 原 audioState)
 *   AUDIO.roll()  AUDIO.result.play(tier) / .warm()
 *   AUDIO.squad.play()
 *   AUDIO.arcPress.play()  AUDIO.pageTurn.play()  AUDIO.switchPress.play()
 *   AUDIO.anchors.start() / .stop() / .ensureDolphin() / .setMuted(flag)
 *                 / .confirm() / .key() / .tap() / .deleteOk() / .cancel() / .state()
 *   AUDIO.death.arm() / .ensure() / .stop() / .setLog(fn) / .state()
 *   AUDIO.unlock()
 *
 * 静音语义与搬迁前完全一致：
 *   · 骰子 / 结果 / 铺底 / BGM：静音＝把 volume 写成 0，播放继续、时间轴不断，不 pause；
 *   · 海豚音与死亡耳鸣：原本就是 pause 路径（iOS 无视 volume），一仍其旧，不改为 volume=0。
 *
 * 契约：index.html 里排在 js/dice.js 之前；本文件不依赖 DICE / DEATH / app.js 的任何局部量。
 */
(function () {
  'use strict';

  /* ============================================================
     一、存档界面 ducking：把 ambient / bgm 压到 30%，退出后回升（原 js/dice.js L57-L113）
     ============================================================ */
  /* ---- 存档界面 ducking：把 ambient / bgm 压到 30%，退出后回升 ----
     单一控制权的做法：duckFactor 只是一个乘子，每条音轨的音量仍由各自的出口函数算，
     这里绝不去写 audio.volume；出口那边也不去读「当前实际音量」当基准
     —— 否则重进时会拿已压低的值当基数，变成 30% × 30%。
     tween 一律从当前 duckFactor 出发，所以中途打断（重进 / 再退）既不跳变也不叠乘。
     受控轨只有 ambient 与 bgm：掷骰、结果音、小队音、死亡耳鸣是事件反馈，不参与。 */
  const DUCK_LEVEL = 0.3;
  const DUCK_MS = 12000;
  const UNDUCK_MS = 2000;
  let duckFactor = 1;
  let duckTarget = 1;
  let duckTimer = null;

  function applyDuckedTracks() {
    applyAmbientVolume();
    applyBgmVolume();
  }

  function tweenDuck(level, durationMs) {
    const to = Math.max(0, Math.min(1, typeof level === 'number' ? level : 1));
    const from = duckFactor;
    const dur = Math.max(0, typeof durationMs === 'number' ? durationMs : 0);
    duckTarget = to;
    if (duckTimer) {
      clearInterval(duckTimer);
      duckTimer = null;
    }
    if (!dur || from === to) {
      duckFactor = to;
      applyDuckedTracks();
      return;
    }
    const start = performance.now();
    duckTimer = setInterval(function () {
      const raw = (performance.now() - start) / dur;
      const t = raw >= 1 ? 1 : raw;
      duckFactor = from + (to - from) * t;
      applyDuckedTracks();
      if (t >= 1) {
        clearInterval(duckTimer);
        duckTimer = null;
        duckFactor = to;
      }
    }, 50);
  }

  /** 进入存档界面：约 12 秒缓降到 level（默认 30%） */
  function duck(opts) {
    const o = opts || {};
    tweenDuck(typeof o.level === 'number' ? o.level : DUCK_LEVEL, typeof o.ms === 'number' ? o.ms : DUCK_MS);
  }

  /** 退出后回升到 1：回到进入前那套音量模型，不重设任何 base */
  function unduck(opts) {
    const o = opts || {};
    tweenDuck(1, typeof o.ms === 'number' ? o.ms : UNDUCK_MS);
  }

  /* ============================================================
     二、骰子音效与短音效池（原 js/dice.js L115-L214）
     ============================================================ */
  /* ---- 骰子音效：投掷起手时响一次，不参与任何判定 ---- */
  const SFX_SRC = 'assets/audio/rolling-dice.m4a';
  const SFX_VOLUME = 0.45;
  let sfx = null;
  let sfxMuted = false;

  function ensureSfx() {
    if (sfx) return sfx;
    try {
      sfx = new Audio(SFX_SRC);
      sfx.preload = 'auto';
      sfx._baseVolume = SFX_VOLUME;
      sfx.volume = sfxMuted ? 0 : SFX_VOLUME;
    } catch (e) {
      sfx = null;
    }
    return sfx;
  }

  /* ---- 短音效 Web Audio 池（审计 P2）：预解码零延迟，HTMLAudio 兜底 ----
     HTMLAudio 首次 new Audio() + play() 在弱网/冷解码下约 0.3-0.5s 体感；
     这里用单个共享 AudioContext 预 fetch + decode，触发时 BufferSource.start(0)，
     仍保留 HTMLAudio 路径做解码失败/未解锁兜底。 */
  const WA = { ctx: null, bufs: new Map(), pending: new Map() };
  function waCtx() {
    if (WA.ctx) return WA.ctx;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      WA.ctx = new AC();
    } catch (e) {
      WA.ctx = null;
    }
    return WA.ctx;
  }
  function waResume() {
    const c = waCtx();
    if (c && c.state === 'suspended') {
      try { c.resume(); } catch (e) { /* noop */ }
    }
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', waResume, { passive: true });
    document.addEventListener('keydown', waResume);
  }
  async function waLoad(src) {
    if (!src || WA.bufs.has(src) || WA.pending.has(src)) return;
    const p = (async () => {
      try {
        const res = await fetch(src);
        if (!res.ok) return;
        const ab = await res.arrayBuffer();
        const c = waCtx();
        if (!c) return;
        const buf = await c.decodeAudioData(ab.slice(0));
        WA.bufs.set(src, buf);
      } catch (e) { /* 失败走 HTMLAudio 兜底 */ }
      WA.pending.delete(src);
    })();
    WA.pending.set(src, p);
    return p;
  }
  function waPlay(src, volume) {
    if (sfxMuted || !src) return false;
    const c = waCtx();
    const buf = WA.bufs.get(src);
    if (!c || !buf || c.state !== 'running') return false;
    try {
      const s = c.createBufferSource();
      s.buffer = buf;
      const g = c.createGain();
      g.gain.value = typeof volume === 'number' ? volume : 0.45;
      s.connect(g).connect(c.destination);
      s.start(0);
      return true;
    } catch (e) {
      return false;
    }
  }
  /** 预热本模块短音效 + 可选外部短音效（app.js 传小队/按键音进来） */
  function warmShortSfx(extra) {
    waResume();
    const list = [SFX_SRC].concat(Object.values(RESULT_SFX));
    if (Array.isArray(extra)) list.push.apply(list, extra);
    list.forEach((s) => { waLoad(s); });
    warmResultSfx();
  }

  function playRollSfx() {
    if (waPlay(SFX_SRC, SFX_VOLUME)) return;
    const a = ensureSfx();
    if (!a) return;
    try {
      a.currentTime = 0;
      const p = a.play();
      if (p && p.catch) p.catch(() => {}); // 自动播放被拦时静默跳过
    } catch (e) {
      /* 播放失败不影响演出 */
    }
  }

  /* ============================================================
     三、结果音效：明骰落定后按档位补一声（原 js/dice.js L216-L247）
     ============================================================ */
  const RESULT_SFX = {
    crit: 'assets/audio/result-crit.m4a',
    success: 'assets/audio/result-success.m4a',
    fail: 'assets/audio/result-fail.m4a'
  };
  /* 三档音量按「最响 400ms 的实测电平」定，不按文件名直觉：
     crit 0.68 → −21 dBFS，success 0.45 → −26 dBFS，fail 0.38 → −26 dBFS。
     大成功要压过成功一档（+5 dB），否则最好那个结果听起来最弱。 */
  const RESULT_VOLUME = { crit: 0.68, success: 0.45, fail: 0.38 };
  const resultCache = {};

  function resultAudio(tier) {
    if (resultCache[tier]) return resultCache[tier];
    const src = RESULT_SFX[tier];
    if (!src) return null;
    try {
      const a = new Audio(src);
      a.preload = 'auto';
      a._baseVolume = RESULT_VOLUME[tier] || 0.45;
      a.volume = sfxMuted ? 0 : a._baseVolume;
      resultCache[tier] = a;
      return a;
    } catch (e) {
      return null;
    }
  }

  /** 起手时先把三档都预热，省得落点那一下才去拉文件 */
  function warmResultSfx() {
    Object.keys(RESULT_SFX).forEach(resultAudio);
  }

  /* ============================================================
     四、替换轨 bgm-horror：整段放完即停（原 js/dice.js L249-L305）
     ============================================================ */
  /* ---- 连续两次失败触发的氛围 BGM：整段放完即停，不循环 ----
     0.32 时它压不住常驻铺底（ambient 0.13 是宽带噪声，掩蔽下听着像没有），
     抬到 0.45：文件峰值 0.649 × 0.45 = −10.7 dBFS，仍有余量不削波。
     另有一条交叠规则：它起播时 ambient 1.5 秒内让位，整段放完再缓起（见 ambientSolo）。 */
  const BGM_SRC = 'assets/audio/bgm-horror.m4a';
  const BGM_VOLUME = 1;
  let bgm = null;

  /** BGM 也走一条出口：音量 = 静音 ? 0 : base × duckFactor。
     非循环音轨同样受 ducking 管；ducking 期间新建的实例在创建时就套用当前因子 */
  function applyBgmVolume() {
    if (!bgm) return;
    try {
      bgm.volume = sfxMuted ? 0 : (typeof bgm._baseVolume === 'number' ? bgm._baseVolume : BGM_VOLUME) * duckFactor;
    } catch (e) {
      /* noop */
    }
  }

  function horrorBgm() {
    if (bgm) return bgm;
    try {
      bgm = new Audio(BGM_SRC);
      bgm.preload = 'auto';
      bgm._baseVolume = BGM_VOLUME;
      bgm.volume = 0;
      bgm.loop = false; // 放完就停
      applyBgmVolume(); // 起手音量也由出口算：ducking 期间新建的实例直接是压过的值
      // 整段放完：把让位给它的 ambient 缓起接回来（t² 缓入，不在接缝处留下"突然有声"的一刀）
      bgm.addEventListener('ended', function () {
        tweenAmbientSolo(1, AMBIENT_RETURN_MS, 'in');
      });
    } catch (e) {
      bgm = null;
    }
    return bgm;
  }

  function playHorrorBgm() {
    const a = horrorBgm();
    if (!a || !a.paused) return; // 已经在放就不打断
    try {
      a.currentTime = 0;
      const p = a.play();
      if (p && p.then) {
        // 真的放出声了才让 ambient 让位；自动播放被拦时铺底不该白白消失
        p.then(function () {
          tweenAmbientSolo(0, AMBIENT_HUSH_MS, 'lin');
        }).catch(function () {});
      } else {
        tweenAmbientSolo(0, AMBIENT_HUSH_MS, 'lin');
      }
    } catch (e) {
      /* noop */
    }
  }

  /* ============================================================
     五、常驻铺底 ambient（原 js/dice.js L307-L580）
     ============================================================ */
  /* ---- 常驻背景音：全程循环铺底，只提供阅读氛围，不参与任何演出与判定 ----
     音量必须显著低于骰子滚动（0.45），否则会盖住起手与结果那两声。 */
  const AMBIENT_SRC = 'assets/audio/ambient.m4a';
  const AMBIENT_VOLUME = 1;
  const AMBIENT_FADE_MS = 10000; // 首次起播：缓入（t²）10 秒
  const AMBIENT_RESUME_MS = 1500; // 解除静音后恢复：短淡入 1.5 秒
  const AMBIENT_HUSH_MS = 1500; // bgm-horror 起播：1.5 秒内让位到 0
  const AMBIENT_RETURN_MS = 2500; // bgm-horror 放完：缓起接回（t² 缓入）
  const AMBIENT_READY_TIMEOUT = 15000; // 只防 Promise 悬挂，不判成功
  let ambient = null; // 全局唯一实例：只创建一次，重复调用不新建、不叠加
  let ambientCreated = 0;
  let ambientArmed = false; // 手势补播监听只挂一次

  /* ---- bgm-horror 独播时的让位乘子 ----
     1 = 铺底照常，0 = 完全静音。与 duckFactor 同一种做法：只是一个乘子，
     绝不去写 volume 本身，所有分量都在 applyAmbientVolume 这一个出口合成，
     所以中途打断（连败再来一段 / 开关静音 / 打开存档抽屉）都不跳变、不叠乘。 */
  let ambientSolo = 1;
  let ambientSoloTimer = null;

  function tweenAmbientSolo(to, durationMs, curve) {
    const target = Math.max(0, Math.min(1, to));
    const from = ambientSolo;
    const dur = Math.max(0, durationMs || 0);
    if (ambientSoloTimer) {
      clearInterval(ambientSoloTimer);
      ambientSoloTimer = null;
    }
    if (!dur || from === target) {
      ambientSolo = target;
      applyAmbientVolume();
      return;
    }
    const start = performance.now();
    ambientSoloTimer = setInterval(function () {
      const raw = (performance.now() - start) / dur;
      const t = raw >= 1 ? 1 : raw;
      const k = curve === 'in' ? t * t : t; // 'in' = 缓起（前慢后快），'lin' = 线性让位
      ambientSolo = from + (target - from) * k;
      applyAmbientVolume();
      if (t >= 1) {
        clearInterval(ambientSoloTimer);
        ambientSoloTimer = null;
        ambientSolo = target;
        applyAmbientVolume();
      }
    }, 40);
  }

  // 加载状态：canplay 允许起播，canplaythrough 只记录完整缓冲
  const ambientLoad = { started: false, canplay: false, canplaythrough: false, error: null, timedOut: false };
  let ambientReadyPromise = null;

  // 淡入状态：idle → running → done。重复 play 不重开计时、不建第二个定时器
  let fadeState = 'idle';
  let fadeProgress = 0;
  let fadeStart = 0;
  let fadeDur = AMBIENT_FADE_MS;
  let fadeTimer = null;

  /** 唯一的音量出口：最终音量 = 静音 ? 0 : 0.13 × 淡入进度 × duckFactor × ambientSolo。
      任何路径都不直接写 volume —— 淡入、ducking 与 bgm 让位在这里合成，谁也不覆盖谁 */
  /* ---- iOS / 部分 Android WebView 不认 <audio>.volume ----
     那类设备上读得到写入值，但实际输出恒定在元素自己的电平：写 volume 的淡入、ducking
     与 bgm 让位在那里等于没写，铺底一上来就是满音量（本文件静音开关那段也记了同一条：
     「iOS 无视 volume」）。能把音量真正压下去的只有 Web Audio 的 GainNode，所以一旦
     AudioContext 被手势解锁（state === 'running'），就把铺底接进一张最小的图：
     MediaElementSource → Gain → destination；此后所有音量分量都写到 gain 上，
     元素的 volume 固定为 1 交给图去衰减。接不上图（ctx 未解锁 / 建图失败 / 平台不支持）
     就退回写 volume，行为与改动前逐字一致。 */
  const ambientGraph = { source: null, gain: null, failed: false };

  function ensureAmbientGraph() {
    if (ambientGraph.gain) return ambientGraph.gain;
    if (ambientGraph.failed || !ambient) return null;
    const c = waCtx();
    if (!c || c.state !== 'running') return null; // 还没被手势解锁：下一轮再来
    try {
      const source = c.createMediaElementSource(ambient);
      const gain = c.createGain();
      gain.gain.value = 0; // 接图这一瞬先压到 0，随后由出口写目标值，不放出满音量的一帧
      source.connect(gain).connect(c.destination);
      ambientGraph.source = source;
      ambientGraph.gain = gain;
      try {
        ambient.volume = 1; // 音量从此由图负责，元素电平固定满，避免桌面端双重衰减
      } catch (e) {
        /* noop */
      }
      return gain;
    } catch (e) {
      ambientGraph.failed = true;
      return null;
    }
  }

  function applyAmbientVolume() {
    if (!ambient) return;
    const target = sfxMuted ? 0 : AMBIENT_VOLUME * fadeProgress * duckFactor * ambientSolo;
    const gain = ensureAmbientGraph();
    if (gain) {
      try {
        gain.gain.value = target;
        return;
      } catch (e) {
        /* 写 gain 失败：退回写 volume */
      }
    }
    try {
      ambient.volume = target;
    } catch (e) {
      /* noop */
    }
  }

  function stopFade() {
    if (fadeTimer) {
      clearInterval(fadeTimer);
      fadeTimer = null;
    }
    fadeState = 'idle';
    fadeProgress = 0;
    applyAmbientVolume();
  }

  function beginFade(durationMs) {
    if (fadeState === 'running') return; // 已在淡入：不重置计时、不加第二个定时器
    if (!ambient || ambient.paused) return; // 只有真的在出声才淡入
    fadeState = 'running';
    fadeProgress = 0;
    fadeStart = performance.now();
    fadeDur = durationMs || AMBIENT_FADE_MS;
    applyAmbientVolume();
    if (fadeTimer) clearInterval(fadeTimer);
    fadeTimer = setInterval(() => {
      const raw = (performance.now() - fadeStart) / fadeDur;
      const t = raw >= 1 ? 1 : raw;
      fadeProgress = t * t; // 缓入
      applyAmbientVolume();
      if (t >= 1) {
        clearInterval(fadeTimer);
        fadeTimer = null;
        fadeState = 'done';
      }
    }, 50);
  }

  /** 解除静音：短淡入 1.5 秒（还没出声时只归零，等真正起播再淡入） */
  function restartFade() {
    if (!ambient) return;
    if (fadeTimer) {
      clearInterval(fadeTimer);
      fadeTimer = null;
    }
    fadeState = 'idle';
    fadeProgress = 0;
    applyAmbientVolume();
    if (!ambient.paused) beginFade(AMBIENT_RESUME_MS);
  }

  function ensureAmbient() {
    if (ambient) return ambient;
    try {
      ambient = new Audio(AMBIENT_SRC);
      ambient.preload = 'auto';
      ambient._baseVolume = AMBIENT_VOLUME;
      ambient.volume = 0; // 起播一律从 0 淡入
      ambient.loop = true; // 常驻循环，放完接回开头，不重触发
      // 起播（正常起播与手势补播）统一在这里起淡入；已在淡入或已完成就不再重来。
      // 用 playing 而不是 play：play 在自动播放被拦时也会触发，那一次并没有真的出声。
      ambient.addEventListener('playing', () => {
        disarmGesture(); // 真正出声了：手势监听全部撤掉
        if (fadeState === 'idle') beginFade();
      });
      ambientCreated += 1;
    } catch (e) {
      ambient = null;
    }
    return ambient;
  }

  /**
   * Loading 阶段调用：只发起请求与解码准备，不 await、不阻塞启动。
   * 就绪判据是 canplay（115 秒铺底音够起播）；canplaythrough 只记录，不作为前提。
   */
  function preloadAmbient() {
    const a = ensureAmbient();
    if (!a) return Promise.resolve({ ok: false });
    if (ambientReadyPromise) return ambientReadyPromise;
    ambientLoad.started = true;
    ambientReadyPromise = new Promise((resolve) => {
      let settled = false;
      let timer = null;
      function finish(ok) {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        a.removeEventListener('canplay', onCanPlay);
        a.removeEventListener('error', onError);
        resolve({ ok: ok });
      }
      function onCanPlay() {
        ambientLoad.canplay = true;
        finish(true);
      }
      function onError() {
        ambientLoad.error = (a.error && a.error.code) || -1;
        finish(false);
      }
      a.addEventListener('canplay', onCanPlay);
      a.addEventListener('error', onError);
      a.addEventListener('canplaythrough', () => {
        ambientLoad.canplaythrough = true; // 只记录完整缓冲，不延迟起播
      });
      if (a.readyState >= 3) {
        ambientLoad.canplay = true;
        finish(true);
        return;
      }
      timer = setTimeout(() => {
        ambientLoad.timedOut = true; // 兜底不等于成功
        finish(false);
      }, AMBIENT_READY_TIMEOUT);
      try {
        a.load();
      } catch (e) {
        /* noop */
      }
    });
    return ambientReadyPromise;
  }

  /** 自动播放被拦时，等真实手势再补播；静音状态下补播也是 0 音量。
      修复（手势解锁必达）：监听在真正出声（playing 事件）之前不撤，
      拦几次就等几次；补齐 touchstart/touchend/click，覆盖无 PointerEvent 的旧 WebView
      （旧实现踢一脚就摘监听，play() 返回 undefined 时直接失联）；
      切回前台也重试一次。 */
  function disarmGesture() {
    document.removeEventListener('pointerdown', kickGesture, true);
    document.removeEventListener('keydown', kickGesture, true);
    document.removeEventListener('touchstart', kickGesture, true);
    document.removeEventListener('touchend', kickGesture, true);
    document.removeEventListener('click', kickGesture, true);
    document.removeEventListener('visibilitychange', visRetry);
    ambientArmed = false;
  }
  function kickGesture() {
    if (!ambient || !ambient.paused) { disarmGesture(); return; }
    try {
      const p = ambient.play();
      // 成功与否都不撤监听：reject（被拦）或 undefined（旧 WebView 无 Promise）
      // 都留到下一次手势；真正出声靠 playing 事件撤监听
      if (p && p.then) p.catch(() => {});
    } catch (e) { /* 留着监听等下一次手势 */ }
  }
  function visRetry() {
    if (!document.hidden) {
      waResume(); // 切回前台：ctx 可能被挂起过，先解出来，否则接进图的铺底出不了声
      kickGesture();
    }
  }
  function armGestureResume() {
    if (ambientArmed) return;
    ambientArmed = true;
    document.addEventListener('pointerdown', kickGesture, true);
    document.addEventListener('keydown', kickGesture, true);
    document.addEventListener('touchstart', kickGesture, true);
    document.addEventListener('touchend', kickGesture, true);
    document.addEventListener('click', kickGesture, true);
    document.addEventListener('visibilitychange', visRetry);
  }

  /** 幂等：已经在播就直接返回，不重播、不重置时间轴、不新建实例 */
  function startAmbient() {
    const a = ensureAmbient();
    if (!a) return;
    if (!a.paused) return;
    const go = () => {
      if (!ambient || !ambient.paused) return;
      try {
        const p = ambient.play();
        if (p && p.catch) p.catch(() => armGestureResume());
      } catch (e) {
        armGestureResume();
      }
    };
    if (a.readyState >= 3) {
      go();
      return;
    }
    // 未就绪：进入故事后继续等，不阻塞页面；就绪即开播
    preloadAmbient().then((r) => {
      if (r && r.ok) {
        go();
      } else {
        armGestureResume(); // 超时/失败：不判成功，交给手势或后续 play 再试
        go();
      }
    });
  }

  /** 只读状态，供实机核对（created 恒为 1 才说明没有重复创建） */
  function ambientState() {
    return {
      created: ambientCreated,
      playing: Boolean(ambient && !ambient.paused),
      paused: ambient ? ambient.paused : true,
      volume: ambient ? ambient.volume : null,
      loop: ambient ? ambient.loop : null,
      currentTime: ambient ? ambient.currentTime : null,
      readyState: ambient ? ambient.readyState : null,
      load: {
        started: ambientLoad.started,
        canplay: ambientLoad.canplay,
        canplaythrough: ambientLoad.canplaythrough,
        error: ambientLoad.error,
        timedOut: ambientLoad.timedOut
      },
      fade: { state: fadeState, progress: fadeProgress, timers: fadeTimer ? 1 : 0, dur: fadeDur },
      /* Web Audio 图：built=true 说明音量已由 gain 控制（iOS 上 volume 无效时真正的淡入在这里），
         built=false 说明走的是写 volume 的老路；failed=true 表示建图失败、永久回落 */
      graph: {
        built: Boolean(ambientGraph.gain),
        gain: ambientGraph.gain ? ambientGraph.gain.gain.value : null,
        failed: ambientGraph.failed
      }
    };
  }

  /* ============================================================
     六、结果音播放出口与静音清点（原 js/dice.js L654-L674）
     ============================================================ */
  function playResultSfx(tier) {
    if (waPlay(RESULT_SFX[tier], RESULT_VOLUME[tier])) return;
    const a = resultAudio(tier);
    if (!a) return;
    try {
      a.currentTime = 0;
      const p = a.play();
      if (p && p.catch) p.catch(() => {});
    } catch (e) {
      /* 播不出来不影响演出 */
    }
  }

  function allSfx() {
    const list = [];
    if (sfx) list.push(sfx);
    Object.keys(resultCache).forEach((k) => list.push(resultCache[k]));
    if (bgm) list.push(bgm);
    if (ambient) list.push(ambient);
    return list.filter(Boolean);
  }

  /* ============================================================
     七、静音（原 js/dice.js L676-L697 + app.js applyMute 的音频分发 + death.js DEATH.setMuted）
     ============================================================ */
  /** 静音＝把音量降到 0，播放继续进行，时间轴不被打断 */
  function setDiceMuted(flag) {
    sfxMuted = Boolean(flag);
    allSfx().forEach((a) => {
      if (a === ambient) return; // 背景音走统一音量模型，不在这里直接写 volume
      if (a === bgm) return; // BGM 同样走自己的出口（含 duckFactor）
      try {
        a.volume = sfxMuted ? 0 : (typeof a._baseVolume === 'number' ? a._baseVolume : 0.45);
      } catch (e) {
        /* noop */
      }
    });
    if (ambient) {
      if (sfxMuted) stopFade(); // 淡入中静音：立即归零
      else restartFade(); // 解除静音：重新 3 秒淡入
    }
    applyBgmVolume(); // 静音切换不能把 ducking 冲掉：仍由出口乘因子
  }

  function isMuted() {
    return sfxMuted;
  }

  /**
   * 全站静音开关：按搬迁前 app.js applyMute 里的调用顺序串起四段——
   *   DICE.setMuted → ANCHORS_AUDIO.setMuted → squad 元素音量 → DEATH.setMuted
   * 四段原先在同一次 applyMute 里被同一个值调用，所以这里仍是同一个值、同一个顺序。
   */
  function setMuted(flag) {
    setDiceMuted(flag);
    anchorsSetMuted(flag);
    squadSfx.muted = Boolean(flag);
    if (squadSfx.audio) squadSfx.audio.volume = squadSfx.muted ? 0 : SQUAD_SFX.volume;
    setDeathMuted(flag);
  }

  /* ============================================================
     八、ducking 因子与受控两轨的只读状态（原 js/dice.js L699-L708）
     ============================================================ */
  /** 只读：ducking 因子与受控两轨的当前实际音量，供实机核对 */
  function audioState() {
    return {
      duck: { factor: duckFactor, target: duckTarget, timers: duckTimer ? 1 : 0 },
      tracks: {
        ambient: ambient ? { volume: ambient.volume, base: ambient._baseVolume, fade: fadeProgress, paused: ambient.paused } : null,
        bgm: bgm ? { volume: bgm.volume, base: bgm._baseVolume, paused: bgm.paused } : null
      }
    };
  }

  /* ============================================================
     九、小队变更音（原 js/app.js L503-L542 的音频部分）
     ============================================================ */
  /* 队伍变更音效：入队 / 离队共用一声，只在标签全部落位后响一次；
     一次更新里不管增减几名队员，都只响一次。静音走 #sndBtn 的同一出口。 */
  const SQUAD_SFX = { src: 'assets/audio/squad-change.m4a', volume: 0.45 };
  const squadSfx = { audio: null, muted: false };

  function ensureSquadSfx() {
    if (squadSfx.audio) return squadSfx.audio;
    try {
      squadSfx.audio = new Audio(SQUAD_SFX.src);
      squadSfx.audio.preload = 'auto';
      squadSfx.audio.volume = squadSfx.muted ? 0 : SQUAD_SFX.volume;
    } catch (e) {
      squadSfx.audio = null;
    }
    return squadSfx.audio;
  }

  function playSquadSfx() {
    if (squadSfx.muted) return;
    // 审计 P2：Web Audio 预解码优先，零延迟；失败回落 HTMLAudio
    if (waPlay(SQUAD_SFX.src, SQUAD_SFX.volume)) return;
    const a = ensureSquadSfx();
    if (!a) return;
    try {
      a.currentTime = 0;
      const p = a.play();
      if (p && p.catch) p.catch(() => {}); // 自动播放被拦时静默跳过
    } catch (e) {
      /* 播放失败不影响演出 */
    }
  }

  /* ============================================================
     十、状态卡 / 翻页 / 抽屉开关 三声（原 js/app.js L1572-L1658）
     ============================================================ */
  /* ---------------- 三张状态卡的按动音 ----------------
     素材 assets/audio/arc-card-press.wav（金属按键一下，0.074s）。三张卡共用同一声，
     单素材单实例、每次从头播：连点就是连响，不排队、不叠尾。
     静音走 #sndBtn 的同一出口（isMuted），静音时不出声也不补播；
     被自动播放策略拦下或素材缺失时静默失败，卡片照常切换状态。 */
  const ARC_PRESS_SRC = 'assets/audio/arc-card-press.m4a';
  const ARC_PRESS_VOLUME = 0.35; // 与 anchors-key.wav 同档：按得见，但不抢戏
  let arcPressEl = null;

  function playArcPress() {
    if (isMuted()) return;
    if (waPlay(ARC_PRESS_SRC, ARC_PRESS_VOLUME)) return;
    try {
      if (!arcPressEl) {
        arcPressEl = new Audio(ARC_PRESS_SRC);
        arcPressEl.preload = 'auto';
      }
      arcPressEl.currentTime = 0;
      arcPressEl.volume = ARC_PRESS_VOLUME;
      const p = arcPressEl.play();
      if (p && p.catch) p.catch(function () {});
    } catch (e) {
      /* 素材缺失或解码失败：不出声，界面照常 */
    }
  }

  /* ---------------- 入口的翻页音 ----------------
     素材 assets/audio/page-turn.wav（纸页翻过一下，0.784s，峰值 0.939 / RMS 0.043）。
     挂在 openSheet()：幕索引、馆藏室两个 dock 入口，以及死亡盒的「打开幕索引」、
     从原话跳楼层开馆藏室，走的都是这一处，所以只有一枚素材、一个调用点，不会漏也不会双响。
     单素材单实例、每次从头播：关掉再点就是重新翻一页，不排队、不叠尾。
     静音走 #sndBtn 的同一出口（isMuted），静音时不出声也不补播；
     被自动播放策略拦下或素材缺失时静默失败，抽屉照常打开。 */
  const PAGE_TURN_SRC = 'assets/audio/page-turn.m4a';
  const PAGE_TURN_VOLUME = 0.5; // 素材很尖：峰值 0.939 压到 0.47 输出，落在界面提示音这一档
  let pageTurnEl = null;

  function playPageTurn() {
    if (isMuted()) return;
    if (waPlay(PAGE_TURN_SRC, PAGE_TURN_VOLUME)) return;
    try {
      if (!pageTurnEl) {
        pageTurnEl = new Audio(PAGE_TURN_SRC);
        pageTurnEl.preload = 'auto';
      }
      pageTurnEl.currentTime = 0;
      pageTurnEl.volume = PAGE_TURN_VOLUME;
      const p = pageTurnEl.play();
      if (p && p.catch) p.catch(function () {});
    } catch (e) {
      /* 素材缺失或解码失败：不出声，抽屉照常开 */
    }
  }

  /* ---------------- 抽屉头两颗键的开关音 ----------------
     素材 assets/audio/switch-press.wav（轻按一下，0.081s，峰值 0.985 / RMS 0.084）。
     两颗各管一头：SET（#bAnchor，进记忆锚点）与 OUT（#sx，收起抽屉）共用这一声，
     所以只有一枚素材、一个实例。SET 的加载与打开仍由 anchors/entry.js 管，这里只加声音监听，
     不碰它的状态机：模块没起来、点了重试，按下的那一下照样有声。
     OUT 只在真的收起抽屉时响（三条线点成叉那一下），点抽屉外面关掉不算按了 OUT。
     静音走 #sndBtn 的同一出口（isMuted），素材缺失或被策略拦下时静默失败。 */
  const SWITCH_SRC = 'assets/audio/switch-press.m4a';
  const SWITCH_VOLUME = 0.4; // 素材极尖（峰值 0.985）：压到 0.39 输出，落在键音这一档
  let switchEl = null;

  /* ---- 手机端兜底：首轮被吞的那一声，等下一次真实手势补回来 ----
     移动浏览器的自动播放策略按「用户激活」放行：iOS Safari 与大多数 Android 浏览器在
     合成 click / 延时回调里播放首枚 <audio> 一律给 NotAllowedError，桌面 Chrome 往往侥幸放过，
     所以这一声在手机上经常只有第一下是哑的。做法与死亡耳鸣那条一致：play() 被拒就挂一次性的
     pointerdown / touchstart / keydown（捕获阶段），下一次真实手势补这一声，补完即撤；
     不排队、不叠加，静音期间不补。补的仍是同一素材、同一音量、同一个实例。 */
  let switchRetryArmed = false;

  function disarmSwitchRetry() {
    switchRetryArmed = false;
    document.removeEventListener('pointerdown', switchRetryOnce, true);
    document.removeEventListener('touchstart', switchRetryOnce, true);
    document.removeEventListener('keydown', switchRetryOnce, true);
  }

  function switchRetryOnce() {
    disarmSwitchRetry();
    if (isMuted()) return;
    const a = switchEl;
    if (!a) return;
    try {
      a.currentTime = 0;
      a.volume = SWITCH_VOLUME;
      const p = a.play();
      if (p && p.catch) p.catch(function () {});
    } catch (e) {
      /* noop */
    }
  }

  function armSwitchRetry() {
    if (switchRetryArmed) return;
    switchRetryArmed = true;
    document.addEventListener('pointerdown', switchRetryOnce, true);
    document.addEventListener('touchstart', switchRetryOnce, true);
    document.addEventListener('keydown', switchRetryOnce, true);
  }

  function playSwitch() {
    if (isMuted()) return;
    waResume(); // 首轮：先把 AudioContext 从 suspended 里解出来，waPlay 才有机会命中
    if (waPlay(SWITCH_SRC, SWITCH_VOLUME)) return;
    try {
      if (!switchEl) {
        switchEl = new Audio(SWITCH_SRC);
        switchEl.preload = 'auto';
      }
      switchEl.currentTime = 0;
      switchEl.volume = SWITCH_VOLUME;
      const p = switchEl.play();
      if (p && p.catch) p.catch(function () { armSwitchRetry(); });
    } catch (e) {
      /* 素材缺失或解码失败：不出声，键照常可用 */
    }
  }

  /* ============================================================
     十一、死亡耳鸣：呼吸收尾后 3 秒渐入（原 js/death.js L44-L241）
     ============================================================ */
  /* 死亡耳鸣：血色呼吸收尾后再等 3 秒才渐入。
     素材已在文件侧把 10kHz 一带削掉约 8dB（assets/audio/death-tinnitus.m4a，
     峰 -21.5dBFS / RMS -30.4dBFS），这里只管时间点与增益；静音走 #sndBtn 的同一出口。 */
  const DEATH_TONE = {
    src: 'assets/audio/death-tinnitus.m4a',
    delayMs: 3000, // 呼吸走完之后再等多久（ms）
    fadeMs: 3000, // 渐入时长（ms）
    volume: 0.45, // 渐入到位后的相对增益（素材峰 -21.5dBFS → 约 -28.4dBFS）
    stepMs: 50 // <audio> 兜底路径的音量包络步长
  };
  const deathTone = { audio: null, timer: null, fade: null, muted: false };

  /* ?audio=1 自检面板留在 js/death.js（探针本体不搬），它的日志出口由那边接进来：
     death.js 加载时调用 AUDIO.death.setLog(dtn)。没接线时这两条 dtn 只是空操作。 */
  let deathLog = null;
  function dtn(msg) {
    if (deathLog) deathLog(msg);
  }

  function dtnState(tag) {
    const a = deathTone.audio;
    return (
      tag +
      ' | el=' + (a ? (a.paused ? 'paused' : 'playing') + '@' + a.currentTime.toFixed(2) + ' v' + a.volume.toFixed(2) + ' rs' + a.readyState : 'none')
    );
  }

  /** 收回：停 <audio>、清计时与包络，回到静默起点（重开 / 静音 / 重复触发都走这里） */
  function stopDeathTone() {
    if (deathTone.timer) {
      clearTimeout(deathTone.timer);
      deathTone.timer = null;
    }
    if (deathTone.fade) {
      clearInterval(deathTone.fade);
      deathTone.fade = null;
    }
    const a = deathTone.audio;
    if (!a) return;
    try {
      a.pause();
      a.currentTime = 0;
      a.volume = 0;
    } catch (e) {
      /* noop */
    }
  }

  /** 呼吸动画 finish 时挂表：3 秒后才起播 */
  function armDeathTone() {
    stopDeathTone();
    ensureDeathToneEl(); // 提前把文件挂上，3 秒延迟够加载完
    dtn(dtnState('呼吸收尾，挂 3s 计时'));
    if (deathTone.muted) return;
    deathTone.timer = setTimeout(() => {
      deathTone.timer = null;
      playDeathTone();
    }, DEATH_TONE.delayMs);
  }

  function playDeathTone() {
    if (deathTone.muted) {
      dtn('已静音，跳过');
      return;
    }
    dtn(dtnState('3s 到点'));
    playDeathToneElement();
  }

  function ensureDeathToneEl() {
    if (deathTone.audio) return deathTone.audio;
    try {
      const a = new Audio(DEATH_TONE.src);
      a.preload = 'auto';
      a.volume = 0;
      deathTone.audio = a;
      dtn('创建 <audio>：' + DEATH_TONE.src);
    } catch (e) {
      deathTone.audio = null;
    }
    return deathTone.audio;
  }

  /** 兜底路径：<audio> + 手动音量包络；被自动播放策略拦下时等下一次点击补播 */
  function playDeathToneElement() {
    const a = ensureDeathToneEl();
    if (!a) {
      dtn('<audio> 不可用');
      return;
    }
    try {
      a.currentTime = 0;
      a.volume = 0;
      const p = a.play();
      if (p && p.catch) {
        p.catch((e) => {
          dtn('<audio> 被拒：' + (e && e.name) + '（无用户手势时浏览器会拦，点一下即播）');
          // 一次性的最小补播：玩家动一下就补，不折腾 AudioContext
          const once = () => {
            document.removeEventListener('pointerdown', once, true);
            if (deathTone.muted) return;
            playDeathToneElement();
          };
          document.addEventListener('pointerdown', once, true);
        });
      }
      dtn('<audio> 起播请求已发出');
    } catch (e) {
      dtn('<audio> 抛异常：' + (e && e.name));
      return;
    }
    const steps = Math.max(1, Math.round(DEATH_TONE.fadeMs / DEATH_TONE.stepMs));
    let i = 0;
    if (deathTone.fade) clearInterval(deathTone.fade);
    deathTone.fade = setInterval(() => {
      i += 1;
      const cur = deathTone.audio;
      if (!cur) {
        clearInterval(deathTone.fade);
        deathTone.fade = null;
        return;
      }
      const t = Math.min(1, i / steps);
      cur.volume = DEATH_TONE.volume * t;
      if (t >= 1) {
        clearInterval(deathTone.fade);
        deathTone.fade = null;
      }
    }, DEATH_TONE.stepMs);
  }

  /** 静音开关与 #sndBtn 同一出口：立刻收回耳鸣，解除静音不自动补播（原 death.js L526-L529） */
  function setDeathMuted(muted) {
    deathTone.muted = !!muted;
    if (deathTone.muted) stopDeathTone();
  }

  /* ============================================================
     十二、记忆锚点：海豚循环 + 五枚键音（原 anchors/audio.js L35-L291）
     ============================================================ */
  const SRC = 'assets/audio/anchors-dolphin.m4a';
  const VOLUME = 0.4; // 与耳鸣 / 小队音同档
  const GAP_MIN = 8000; // 首次与每次间隔共用：8–14s，每轮独立随机
  const GAP_MAX = 14000;
  /* 原 anchors/audio.js 里的 DUCK_MS / DUCK_LEVEL 与本文件第一节的 ducking 默认值同名同值
     （12000 / 0.3）。同一个 IIFE 作用域不能重名，这里只改标识符名字，数值一字未改。 */
  const ANCHORS_DUCK_MS = 12000;
  const ANCHORS_DUCK_LEVEL = 0.3;
  const RESUME_DELAY_MS = 5000;
  const RESUME_MS = 2000;

  const BEEP_SRC = 'assets/audio/anchors-confirm.m4a';
  const BEEP_VOLUME = 0.45; // 与 squad-change.wav 同档
  const KEY_SRC = 'assets/audio/anchors-key.m4a';
  const KEY_VOLUME = 0.35; // 素材峰值只有 0.378：0.35 落成「按得见但不抢戏」，比确认音轻一档
  const DELETE_SRC = 'assets/audio/anchors-delete.m4a';
  const DELETE_VOLUME = 0.08; // 素材 RMS 0.549（按键音的十倍），压下来才与界面同量级
  /* 小电视按动音：与抽屉头 SET / OUT 同一枚素材（轻按开关，0.081s，峰值 0.985 / RMS 0.084），
     所以两处听感同档、都是 0.4——峰值压到 0.39 输出，比 0.35 的按键音略亮一档，与「这次点击
     真的触发了操作」的分量相配。只有点机器真的弹出确认条时才响；触发不了操作（只弹 toast）
     的那两种点击不发事件。 */
  const TAP_SRC = 'assets/audio/switch-press.m4a';
  const TAP_VOLUME = 0.4;
  /* 取消键：确认条上的「取消」收条时响一声。素材与馆藏室三张状态卡同一枚
     （金属按键，0.074s，峰值见 assets/audio 实测），音量也同档 0.35——
     「取消」是与「记录 / 回溯 / 重返」同级的操作键，不用「确认」「删除」那两声的分量。 */
  const CANCEL_SRC = 'assets/audio/arc-card-press.m4a';
  const CANCEL_VOLUME = 0.35;

  let dolphin = null;
  let created = 0; // 实例创建次数：恒为 1 才说明没有重复 new
  let plays = 0;
  let gapTimer = 0;
  let gapDueAt = 0;
  let resumeTimer = 0;
  let inScene = false;
  let endedBound = false; // ended 回调的挂/摘状态：退出时连带摘掉，重进再挂
  let epoch = 0; // 一帧内连开连关时用来作废还没生效的 start
  let mutePausedAt = 0; // 静音 pause 时记位：海豚音停在哪（仅供 state 核对，不用于自动补播）

  function ensureDolphin() {
    if (dolphin) return dolphin;
    try {
      dolphin = new Audio(SRC);
      dolphin.preload = 'auto';
      dolphin._baseVolume = VOLUME;
      dolphin.volume = VOLUME;
      created += 1;
    } catch (e) {
      dolphin = null;
    }
    return dolphin;
  }

  function bindEnded() {
    if (!dolphin || endedBound) return;
    dolphin.addEventListener('ended', onEnded);
    endedBound = true;
  }

  function unbindEnded() {
    if (!dolphin || !endedBound) return;
    dolphin.removeEventListener('ended', onEnded);
    endedBound = false;
  }

  /** 播完 → 随机间隔 → 再播。间隔每轮独立随机，避免听起来像机械循环 */
  function onEnded() {
    if (!inScene) return;
    scheduleNext();
  }

  function clearGap() {
    if (gapTimer) {
      clearTimeout(gapTimer);
      gapTimer = 0;
    }
    gapDueAt = 0;
  }

  function clearResume() {
    if (resumeTimer) {
      clearTimeout(resumeTimer);
      resumeTimer = 0;
    }
  }

  /** 只在「没在播」时排下一轮：播放期间不排计时，所以不可能叠出第二次 */
  function scheduleNext() {
    if (!inScene) return;
    clearGap();
    const wait = Math.round(GAP_MIN + Math.random() * (GAP_MAX - GAP_MIN));
    gapDueAt = performance.now() + wait;
    gapTimer = setTimeout(function () {
      gapTimer = 0;
      gapDueAt = 0;
      playOnce();
    }, wait);
  }

  function playOnce() {
    if (!inScene) return;
    const a = ensureDolphin();
    if (!a) return;
    if (isMuted()) {
      scheduleNext(); // 静音：这一轮不出声，循环继续排队
      return;
    }
    try {
      a.currentTime = 0;
      a.volume = VOLUME;
      const p = a.play();
      plays += 1;
      if (p && p.catch) p.catch(function () { scheduleNext(); }); // 被拦/解码失败：不断循环
    } catch (e) {
      scheduleNext();
    }
  }

  /* ---------------- 键音：确认 / 按键 ----------------
     · 确认键 anchors-confirm.wav（0.62s）：前 0.28s 是话机落回底座的那一下闷响，之后才是提示音，整段照播不裁。
     · 按键 anchors-key.wav（0.34s）：记录 / 回溯 / 重返 / 删除文档四个按钮共用的一下轻响。
     同一个工厂做出来的 one-shot：一个素材一个实例，每次从头播，连点就是连响，不排队、不叠尾。
     静音时不发声（时长也不走），退出叠层后迟到的这一声直接丢掉。 */

  function makeOneShot(src, volume) {
    const shot = { el: null, plays: 0 };

    shot.ensure = function () {
      if (shot.el) return shot.el;
      try {
        shot.el = new Audio(src);
        shot.el.preload = 'auto';
        shot.el._baseVolume = volume;
        shot.el.volume = volume;
      } catch (e) {
        shot.el = null;
      }
      return shot.el;
    };

    shot.play = function () {
      if (!inScene) return; // 叠层已经关了：迟到的这一声不补
      const a = shot.ensure();
      if (!a) return;
      if (isMuted()) return; // 静音：不出声
      try {
        a.currentTime = 0;
        a.volume = volume;
        const p = a.play();
        shot.plays += 1;
        if (p && p.catch) p.catch(function () {}); // 被自动播放策略拦下：静默失败，不影响界面操作
      } catch (e) {
        /* noop */
      }
    };

    shot.state = function () {
      const a = shot.el;
      if (!a) return null;
      return {
        paused: a.paused,
        volume: a.volume,
        currentTime: a.currentTime,
        duration: a.duration,
        readyState: a.readyState
      };
    };

    return shot;
  }

  const confirmShot = makeOneShot(BEEP_SRC, BEEP_VOLUME); // 点「确认」
  const keyShot = makeOneShot(KEY_SRC, KEY_VOLUME); // 点「记录 / 回溯 / 重返」，以及删除失败时回落
  const deleteShot = makeOneShot(DELETE_SRC, DELETE_VOLUME); // 删除成功（父页判定 ok 后派事件）
  const tapShot = makeOneShot(TAP_SRC, TAP_VOLUME); // 点小电视弹出确认条的那一下
  const cancelShot = makeOneShot(CANCEL_SRC, CANCEL_VOLUME); // 点确认条上的「取消」

  function duckTracks() {
    duck({ level: ANCHORS_DUCK_LEVEL, ms: ANCHORS_DUCK_MS });
  }

  function unduckTracks() {
    unduck({ ms: RESUME_MS });
  }

  /** 退出 5 秒后才开始回升；这期间又进回来就由 start() 取消这次回升 */
  function scheduleResume() {
    clearResume();
    resumeTimer = setTimeout(function () {
      resumeTimer = 0;
      if (inScene) return;
      unduckTracks();
    }, RESUME_DELAY_MS);
  }

  function anchorsStart() {
    if (inScene) return; // 已在场：不重起循环、不重复 duck
    // 打开事件在下一帧派发，关得太快会先收到 close：等到下一帧再确认自己是不是还该起
    epoch += 1;
    const token = epoch;
    requestAnimationFrame(function () {
      if (token !== epoch || inScene) return;
      if (!document.getElementById('anchorsLayer')) return; // 已经关掉了
      inScene = true;
      clearGap();
      clearResume(); // 上一次退出排的回升作废：现在的目标是继续压低
      ensureDolphin();
      confirmShot.ensure(); // 四枚音效一起热好：点下去不该先等下载
      keyShot.ensure();
      deleteShot.ensure();
      tapShot.ensure();
      bindEnded();
      scheduleNext(); // 首次也要等 8–14s：进入界面不出声，先排一轮随机等待
      duckTracks();
    });
  }

  function anchorsStop() {
    epoch += 1; // 作废还没生效的那次 start
    if (!inScene) return;
    inScene = false;
    clearGap(); // 等待计时
    unbindEnded(); // 播放回调
    try {
      if (dolphin) {
        dolphin.pause(); // 正在播的这一声立刻停
        dolphin.currentTime = 0;
      }
    } catch (e) {
      /* noop */
    }
    scheduleResume();
  }

  /* 静音开关（iOS 无视 volume：在播的海豚音必须 pause 才停得住）。
     true：若在播则 pause 并记位（保留 currentTime，不清零）；
       没在播则不动 gapTimer，原排队继续；
       在播时本无排队，播半截被按停又不会触发 ended，所以补排一轮，循环不断。
       以上都保持「循环照排」：下一轮 playOnce 按 isMuted 跳过并继续排队。
     false：不自动补播，等下一轮 scheduleNext 自然出声（playOnce 会从头播）。 */
  function anchorsSetMuted(muted) {
    if (!muted) return; // 解静音不自动补播
    if (!inScene) return;
    try {
      if (dolphin && !dolphin.paused) {
        mutePausedAt = dolphin.currentTime || 0; // 记位
        dolphin.pause(); // iOS：volume 按不住，只能 pause
        if (!gapTimer) scheduleNext(); // 在播时无排队：补一轮，循环照排不断
      }
    } catch (e) {
      /* noop */
    }
    // 没在播：不动 gapTimer，原排队继续
  }

  /** 只读状态，供实机核对：created 恒为 1、timers 不会同时多于 1 个（原 ANCHORS_AUDIO.state） */
  function anchorsState() {
    return {
      inScene: inScene,
      created: created,
      plays: plays,
      mutePausedAt: mutePausedAt,
      beeps: confirmShot.plays,
      keys: keyShot.plays,
      deletes: deleteShot.plays,
      taps: tapShot.plays,
      cancels: cancelShot.plays,
      endedBound: endedBound,
      nextInMs: gapTimer ? Math.max(0, Math.round(gapDueAt - performance.now())) : 0,
      timers: { gap: gapTimer ? 1 : 0, resume: resumeTimer ? 1 : 0 },
      dolphin: dolphin
        ? {
            paused: dolphin.paused,
            volume: dolphin.volume,
            currentTime: dolphin.currentTime,
            duration: dolphin.duration,
            readyState: dolphin.readyState
          }
        : null,
      beep: confirmShot.state(),
      key: keyShot.state(),
      deleteSound: deleteShot.state(),
      tap: tapShot.state(),
      cancel: cancelShot.state(),
      duck: audioState()
    };
  }

  /* ============================================================
     十三、对外：window.AUDIO（固定具名键，不做通用的 track(id, opts)）
     ============================================================ */
  /** 只读：短音效那几条轨的现状（全部取自原有变量，不新增状态、不改行为） */
  function sfxState() {
    const results = {};
    Object.keys(RESULT_SFX).forEach((k) => {
      const a = resultCache[k];
      results[k] = a ? { volume: a.volume, base: a._baseVolume, paused: a.paused, currentTime: a.currentTime } : null;
    });
    return {
      muted: sfxMuted,
      roll: sfx ? { volume: sfx.volume, base: sfx._baseVolume, paused: sfx.paused } : null,
      results: results,
      decoded: WA.bufs.size,
      pending: WA.pending.size,
      squad: squadSfx.audio ? { volume: squadSfx.audio.volume, paused: squadSfx.audio.paused, muted: squadSfx.muted } : null,
      arcPress: arcPressEl ? { volume: arcPressEl.volume, paused: arcPressEl.paused } : null,
      pageTurn: pageTurnEl ? { volume: pageTurnEl.volume, paused: pageTurnEl.paused } : null,
      switchPress: switchEl ? { volume: switchEl.volume, paused: switchEl.paused } : null
    };
  }

  const AUDIO = {
    /* 常驻铺底（原 startAmbient / preloadAmbient / ambientState）。
       原实现没有「停掉铺底」的路径，所以这里不提供 stop：不补原码没有的能力。 */
    bed: {
      start: startAmbient,
      preload: preloadAmbient,
      state: ambientState
    },
    /* 替换轨 bgm-horror（原 playHorrorBgm）。同样没有 stop 路径：整段放完自然停。 */
    replace: {
      play: playHorrorBgm,
      state: function () {
        return bgm ? { volume: bgm.volume, base: bgm._baseVolume, paused: bgm.paused } : null;
      }
    },
    /* 短音效（原 waPlay / warmShortSfx）；play 返回 true 表示 Web Audio 池已发声，与原 playShort 一致 */
    sfx: {
      play: waPlay,
      warm: warmShortSfx,
      state: sfxState
    },
    roll: playRollSfx,
    result: {
      play: playResultSfx,
      warm: warmResultSfx
    },
    squad: {
      play: playSquadSfx,
      ensure: ensureSquadSfx
    },
    arcPress: { play: playArcPress },
    pageTurn: { play: playPageTurn },
    switchPress: { play: playSwitch },
    anchors: {
      start: anchorsStart,
      stop: anchorsStop,
      ensureDolphin: ensureDolphin,
      setMuted: anchorsSetMuted,
      confirm: function () { confirmShot.play(); },
      key: function () { keyShot.play(); },
      tap: function () { tapShot.play(); },
      deleteOk: function () { deleteShot.play(); },
      cancel: function () { cancelShot.play(); },
      state: anchorsState
    },
    death: {
      arm: armDeathTone,
      ensure: ensureDeathToneEl,
      stop: stopDeathTone,
      /* 原来的 DEATH.setMuted 语义：只收回耳鸣，不动别的音轨。全局静音由本文件底部的
         setMuted(flag) 统一分发到它，两处入口调用的是同一个函数。 */
      setMuted: setDeathMuted,
      /** 把 death.js 里 ?audio=1 探针的日志出口接进来（探针本体留在那边） */
      setLog: function (fn) { deathLog = typeof fn === 'function' ? fn : null; },
      state: function () {
        const a = deathTone.audio;
        return {
          muted: deathTone.muted,
          armed: Boolean(deathTone.timer),
          fading: Boolean(deathTone.fade),
          el: a
            ? {
                paused: a.paused,
                volume: a.volume,
                currentTime: a.currentTime,
                readyState: a.readyState
              }
            : null
        };
      }
    },
    duck: duck,
    unduck: unduck,
    setMuted: setMuted,
    /* 原 window.DICE.setMuted 的语义：只静音骰子 / 结果 / 铺底 / BGM 这四类，
       不动小队音、海豚音与耳鸣。window.DICE 的兼容转发指向它；全局静音走上面的 setMuted。 */
    setDiceMuted: setDiceMuted,
    isMuted: isMuted,
    state: audioState,
    unlock: waResume
  };

  window.AUDIO = AUDIO;
})();
