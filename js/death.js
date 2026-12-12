/**
 * DEATH · 死亡演出与结算（原 js/app.js「终局」整块搬出）
 *
 * 职责：
 *   1. 血色呼吸覆盖层（runDeathVeil）+ CRT 屏幕质感（ensureCrt）
 *   2. 死亡耳鸣（只调 AUDIO.death.*，实现在 js/audio.js）+ ?audio=1 自检面板
 *   3. 死亡正文（renderDeathBox）+ 钉屏（pinDeathScreen）
 *   4. 死亡结算（settleFarthest / loadFarthest / FAR_KEY）
 *   5. 演出窗口标志 performing：showDeath 置位、死亡正文落定（renderDeathBox）复位；
 *      对外 isPerforming() + nm:death-start 事件——app.js 据此在演出期间禁用 dock 入口
 *
 * 依赖方向单一：本模块不引用 app.js 的任何局部量，全部由 DEATH.init(ctx) 注入：
 *   ctx.S             主状态对象（读写 S.deaths / S.finished / S.endKind / S.farthest）
 *   ctx.flow / read   阅读区容器
 *   ctx.esc           转义
 *   ctx.openIndex     死亡正文里「打开幕索引」按钮
 *   ctx.saveState     落存档
 *   ctx.stopBleedVeil 失血红层（BLEED 块留在 app.js）
 *
 * 契约：index.html 里排在 js/app.js 之前；app.js 在 IIFE 末尾调 DEATH.init()。
 */
(function () {
  'use strict';

  let S = null;
  let flow = null;
  let read = null;
  let esc = null;
  let openIndex = null;
  let saveState = null;
  let stopBleedVeil = null;

  function init(c) {
    if (!c) return;
    S = c.S;
    flow = c.flow;
    read = c.read;
    esc = c.esc;
    openIndex = c.openIndex;
    saveState = c.saveState;
    stopBleedVeil = c.stopBleedVeil || function () {};
  }

  /* ---------------- 死亡耳鸣 ---------------- */

  const DEATH_VEIL_MS = 4800;

  /* 死亡耳鸣：素材、3 秒延迟与 3 秒渐入包络已原样搬到 js/audio.js（AUDIO.death.*），
     这里不再持有任何音频实例或计时器；本文件只负责「什么时候挂表 / 什么时候收回」。 */

  /* ---- 死亡音效自检面板：只在 index.html?audio=1 时出现，正常浏览看不到 ---- */
  const AUDIO_PANEL = /[?&]audio=1\b/.test(location.search);
  const audioNotes = [];
  let audioPanel = null;

  function ensureAudioPanel() {
    if (audioPanel) return audioPanel;
    audioPanel = document.createElement('pre');
    audioPanel.style.cssText =
      'position:fixed;left:12px;bottom:12px;z-index:9999;max-width:56ch;max-height:42vh;overflow:auto;' +
      'margin:0;padding:10px 12px;background:rgba(10,8,7,.92);border:1px solid #3a2f2a;border-radius:8px;' +
      'color:#c4b6a9;font:11px/1.55 ui-monospace,Menlo,monospace;white-space:pre-wrap;pointer-events:none;';
    document.body.appendChild(audioPanel);
    return audioPanel;
  }

  function dtn(msg) {
    audioNotes.push(new Date().toLocaleTimeString('zh-CN', { hour12: false }) + ' · ' + msg);
    if (audioNotes.length > 40) audioNotes.shift();
    if (!AUDIO_PANEL) return;
    ensureAudioPanel().textContent = audioNotes.join('\n');
  }

  /* ?audio=1 探针的日志出口接给 AUDIO：耳鸣那几条 dtn 现在住在 js/audio.js，
     日志字符串与顺序一字未改，仍然进同一个面板（探针本体留在本文件）。 */
  if (window.AUDIO && window.AUDIO.death) window.AUDIO.death.setLog(dtn);

  /* 音频探针：?audio=1 时把页面里每个 <audio> 的播放状态摊在面板上。
     dice.js 的音效都是懒创建，而 app.js 在它之后执行——这里包的构造函数
     仍然能抓到骰子 / 结果 / 环境音那几个元素，方便确认“到底谁没响”。 */
  const audioProbe = [];
  if (AUDIO_PANEL) {
    const RealAudio = window.Audio;
    if (RealAudio) {
      window.Audio = function (src) {
        const el = new RealAudio(src);
        const rec = { name: String(src).split('/').pop(), el, plays: [] };
        audioProbe.push(rec);
        const origPlay = el.play.bind(el);
        el.play = function () {
          const p = origPlay();
          const slot = { at: new Date().toLocaleTimeString('zh-CN', { hour12: false }), err: null };
          rec.plays.push(slot);
          if (p && p.catch) {
            p.catch((e) => {
              slot.err = e && e.name;
            });
          }
          return p;
        };
        return el;
      };
      window.Audio.prototype = RealAudio.prototype;
    }
    setInterval(() => {
      if (!document.body) return;
      const panel = ensureAudioPanel();
      const lines = audioNotes.slice();
      lines.push('— 页面音频探针 —');
      audioProbe.forEach((r) => {
        const a = r.el;
        const last = r.plays[r.plays.length - 1];
        lines.push(
          (a.paused ? '⏸ ' : '▶ ') +
            r.name +
            ' cur=' + a.currentTime.toFixed(2) +
            ' vol=' + a.volume.toFixed(2) +
            ' rs=' + a.readyState +
            (last ? ' 上次play ' + last.at + (last.err ? ' ✗' + last.err : ' ✓') : ' 未 play 过')
        );
      });
      audioPanel.textContent = lines.join('\n');
    }, 600);
  }

  /* 耳鸣的播放实现（DEATH_TONE / stopDeathTone / armDeathTone / playDeathTone /
     ensureDeathToneEl / playDeathToneElement 的 3s 延迟与 3s 渐入包络）已原样搬到 js/audio.js：
     AUDIO.death.arm() / .ensure() / .stop() / .state()。本文件只调用，不再自己造 <audio>。
     上面的 dtn 仍是 ?audio=1 探针的日志出口，加载时接给 AUDIO（见下方的 AUDIO.death.setLog）。 */

  /* ---------------- 血色覆盖层 ---------------- */

  const VEIL_GRADIENT =
    'radial-gradient(ellipse 56% 60% at 65% 48%,' +
    'rgba(96,14,12,0) 16%, rgba(96,14,12,.26) 38%, rgba(96,14,12,.58) 62%,' +
    'rgba(96,14,12,.86) 84%, rgba(96,14,12,.98) 100%)';

  /** 覆盖层由 JS 自建：即使浏览器缓存了旧版 index.html 也能正常工作 */
  function ensureVeil() {
    let v = document.getElementById('deathVeil');
    if (!v) {
      v = document.createElement('div');
      v.id = 'deathVeil';
      v.setAttribute('aria-hidden', 'true');
      document.body.appendChild(v);
    }
    v.style.position = 'fixed';
    v.style.inset = '0';
    v.style.zIndex = '10';
    v.style.pointerEvents = 'none';
    v.style.overflow = 'hidden';
    return v;
  }

  /**
   * CRT 滤镜层：独立覆盖层，z-index 20 —— 压在主视图（≤ #flow 的 11）之上、
   * 菜单 #sheet 的 30 之下。样式全在 css/style.css 的 #deathCrt 里。
   */
  function ensureCrt() {
    let el = document.getElementById('deathCrt');
    if (!el) {
      el = document.createElement('div');
      el.id = 'deathCrt';
      el.setAttribute('aria-hidden', 'true');
      document.body.appendChild(el);
    }
    return el;
  }

  /**
   * 血色呼吸：scale 收缩＝向中心侵入，张开＝退回四周；opacity 只负责浓度。
   * 呼吸走完**不消散**，停在稳定的红色上，一直留到玩家重开。
   */
  let deathAnim = null;
  let crtTimer = null; // 死亡后多久让 CRT 上电（固定计时，不等动画回调）
  let performing = false; // 死亡演出进行中（showDeath 置位 → renderDeathBox 落定复位）

  /** 重开时撤掉死亡红层与 CRT 滤镜（死亡特效接管画面，直到重开为止） */
  function clearDeathVeil() {
    const veil = document.getElementById('deathVeil');
    if (deathAnim) {
      try {
        deathAnim.cancel();
      } catch (e) {
        /* noop */
      }
      deathAnim = null;
    }
    if (veil) veil.innerHTML = '';
    if (crtTimer) {
      clearTimeout(crtTimer);
      crtTimer = null;
    }
    const crt = document.getElementById('deathCrt');
    if (crt) {
      // 重开不等那 5 秒的过曝过渡：临时换成 0.2 秒，快速退干净再还原
      // （#deathCrt 的 transition 是 5s，直接 remove('on') 会把残影拖两秒以上）
      const prev = crt.style.transition;
      crt.style.transition = 'opacity .2s ease';
      crt.classList.remove('on');
      setTimeout(() => {
        crt.style.transition = prev;
      }, 240);
    }
    AUDIO.death.stop(); // 耳鸣跟着红层一起收：重开时 3 秒计时与渐入都作废
    if (flow) flow.classList.remove('is-dead'); // 底部留白还给正常阅读（死亡页已撤）
  }

  function runDeathVeil(done) {
    const veil = ensureVeil();
    // CRT 不跟着动效一起起：死亡后 8 秒才上电，再用 5 秒走完过曝（见 CSS 的 transition）。
    // 新建的元素不能在同一帧直接加 .on：浏览器拿不到 opacity:0 的基线，过渡会被跳过
    // （实测直接加 class 时首帧就是 1）。先读一次基线，计时器到点再加。
    const crt = ensureCrt();
    getComputedStyle(crt).opacity;
    if (crtTimer) clearTimeout(crtTimer);
    crtTimer = setTimeout(() => {
      crtTimer = null;
      crt.classList.add('on');
    }, 8000);
    veil.innerHTML = ''; // 上一次的图层先清掉，避免叠色
    const layer = document.createElement('div');
    layer.style.cssText =
      'position:absolute;inset:-12%;transform-origin:50% 50%;' +
      'background:' + VEIL_GRADIENT;
    veil.appendChild(layer);

    const frames = [
      { transform: 'scale(1.42)', opacity: 0.42, offset: 0 },
      { transform: 'scale(1.06)', opacity: 0.92, offset: 0.12 },
      { transform: 'scale(1.34)', opacity: 0.52, offset: 0.26 },
      { transform: 'scale(0.96)', opacity: 1.0, offset: 0.4 },
      { transform: 'scale(1.26)', opacity: 0.58, offset: 0.54 },
      { transform: 'scale(0.86)', opacity: 1.0, offset: 0.68 },
      { transform: 'scale(0.96)', opacity: 0.72, offset: 0.82 },
      { transform: 'scale(1)', opacity: 0.78, offset: 1 } // 停住，不淡出、不移除
    ];

    let settled = false;
    const finish = () => {
      if (settled) return; // cancel 时不再重复落正文
      settled = true;
      deathAnim = null;
      done();
      AUDIO.death.arm(); // 呼吸收尾 → 3 秒后耳鸣渐入（延迟/渐入时长见 js/audio.js 的 DEATH_TONE）
    };

    if (typeof layer.animate === 'function') {
      deathAnim = layer.animate(frames, { duration: DEATH_VEIL_MS, easing: 'ease-in-out', fill: 'forwards' });
      deathAnim.onfinish = finish;
      deathAnim.oncancel = finish;
    } else {
      setTimeout(finish, DEATH_VEIL_MS); // 极老浏览器：至少不卡住流程
    }
  }

  /* ---------------- 钉屏 ---------------- */

  /**
   * 死亡页钉屏：滚到本节顶部，让上文整屏退出视口。
   * 不能只滚一次——字体、行高、CRT 淡入都会改高度，所以首帧、下一帧、
   * 以及 500/1200/2200/3200ms 各校一次；直接写 scrollTop 也顺手打断
   * 上一次还在走的 smooth 滚动（否则会停在半路，上面露出半行字）。
   */
  function pinDeathScreen(el) {
    const settle = () => {
      if (!el || !el.isConnected) return;
      const top = Math.max(0, el.offsetTop);
      const max = Math.max(0, read.scrollHeight - read.clientHeight);
      // 通常 top 就是终点；若只差十几像素（边框/内阴影带来的零头）就直接贴底，
      // 免得还能被滚轮再推动一小节
      const target = max - top <= 24 ? max : Math.min(top, max);
      if (Math.abs(read.scrollTop - target) < 2) return; // 已到位就别再打断滚动
      read.scrollTo({ top: target, behavior: 'smooth' }); // 平滑下去，不要瞬间跳屏
    };
    settle();
    // 字体、行高、动画都可能在滚动途中改高度：等它们稳定再补一次。
    // 每次补之前都先判定是否已到位，避免反复重置 smooth 动画。
    [500, 1200, 2200, 3200].forEach((ms) => setTimeout(settle, ms));
  }

  /* ---------------- 最远幕结算 ---------------- */

  const FAR_KEY = 'novel-memorial:farthest';

  function loadFarthest() {
    const n = Number(localStorage.getItem(FAR_KEY) || 0);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  /** 只在抵达死亡节点时结算：历史最远幕只增不减，回档不降低 */
  function settleFarthest() {
    const prev = loadFarthest();
    const next = Math.max(prev, S.runMax || 0);
    if (next > prev) {
      try {
        localStorage.setItem(FAR_KEY, String(next));
      } catch (e) {
        /* noop */
      }
    }
    S.farthest = next;
    return next;
  }

  /**
   * 对外写入口：把最远幕抬到 order，只增不减（与 settleFarthest 同一套语义与同一个键）。
   * 启封存档时用：槽里的 far 是封存那一刻的解锁进度，恢复后不能比它更低，
   * 但也不允许把已经解锁过的内容压回去。
   */
  function raiseFarthest(order) {
    const want = Number(order) || 0;
    const prev = loadFarthest();
    const next = Math.max(prev, S.farthest || 0, want);
    if (next > prev) {
      try {
        localStorage.setItem(FAR_KEY, String(next));
      } catch (e) {
        /* noop */
      }
    }
    S.farthest = next;
    return next;
  }

  /* ---------------- 死亡页 ---------------- */

  /** 骰子投完再起血色呼吸；呼吸散尽才落死亡正文 */
  function showDeath() {
    S.finished = true; // 锁住选项交互
    S.endKind = 'dead';
    performing = true; // 演出窗口开始：dock 入口禁用，落定后在 renderDeathBox 里复位
    try {
      document.dispatchEvent(new CustomEvent('nm:death-start'));
    } catch (e) { /* 派发失败不影响演出本身 */ }
    AUDIO.death.ensure(); // 提前挂上文件：呼吸 4.8s + 延迟 3s，够加载完

    // 死亡结算：更新历史最远幕（只增不减），档案解锁范围随之确定
    settleFarthest();

    // 失血让位给死亡特效：立刻撤掉红层，并把失血计数归零
    stopBleedVeil();
    if (window.DICE && typeof window.DICE.endBleed === 'function') window.DICE.endBleed();

    const startVeil = () => {
      runDeathVeil(renderDeathBox); // 血散尽才落死亡正文
    };

    // 1) 先让骰子投完（结果音效由 perform 内部播；这一次不计入失血）
    let tries = 0;
    const roll = () => {
      const p = window.DICE.perform({ allow: 'fail', count: false });
      if (p && p.then) {
        p.then((v) => {
          if (!v && tries < 8) {
            tries += 1;
            setTimeout(roll, 260);
            return;
          }
          // 2) 投掷结束 → 血色呼吸
          startVeil();
        }).catch(() => {
          // 链条断在任一环（投掷 reject / 呼吸起手抛错）：演出无法继续，
          // 必须解除入口锁定——否则 performing 永久卡死，dock 再也点不开
          performing = false;
        });
      } else {
        startVeil();
      }
    };
    setTimeout(roll, 80);
  }

  /** 6) 呼吸散尽后，用现有阅读器落死亡标题与正文 */
  function renderDeathBox() {
    const pool = (S.deaths && S.deaths.lines) || [];
    const line = pool.length ? window.DICE.pick(pool) : '';

    const box = document.createElement('div');
    box.className = 'end dead';
    box.innerHTML =
      '<h3>你死了</h3>' +
      (line ? '<p class="death-line">' + esc(line) + '</p>' : '') +
      '<p class="death-gap">这条路径由原作的选项直接抵达「失败」。</p>' +
      '<p>屏幕前的你不会因此消失，可从幕索引继续。</p>';

    const btn = document.createElement('button');
    btn.className = 'btn';
    btn.type = 'button';
    btn.textContent = '打开幕索引';
    btn.addEventListener('click', openIndex);
    box.appendChild(btn);

    flow.appendChild(box);
    flow.classList.add('is-dead'); // 收掉底部 30vh 留白，滚动上限＝本节顶部
    pinDeathScreen(box);
    saveState();
    performing = false; // 演出落定：dock 入口恢复（app.js 的释放轮询到此为止）
  }

  /* ---------------- 对外 ---------------- */

  window.DEATH = {
    init,
    show: showDeath,
    clear: clearDeathVeil,
    loadFarthest,
    raiseFarthest,
    /** 死亡演出是否进行中（showDeath → 死亡盒落定）；app.js 据此禁用 dock 入口 */
    isPerforming() {
      return performing;
    },
    /* 静音开关的语义一字未改：静音立刻收回耳鸣，解除静音不自动补播，也不动其他音轨。
       实现已搬到 js/audio.js 的 AUDIO.death.setMuted；全局静音走 AUDIO.setMuted 时会分发到它。 */
    setMuted(muted) {
      window.AUDIO.death.setMuted(muted);
    }
  };
})();
