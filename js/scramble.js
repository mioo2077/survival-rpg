/**
 * BOOT · 字幕乱码解码
 *
 * 启动层每行阶段字幕出现时调用一次：从左向右逐位锁定，未锁定位置每帧取乱码字，
 * 进度用线性节奏（不做缓动，逐位锁定本身就是节奏），rAF 驱动。
 *
 *   window.FX.scramble(el, 360)  →  Promise（解码结束 resolve）
 *
 * 约定：
 *   1. 只改文本节点，行内的子元素不受影响
 *   2. 首帧同步落乱码，不会先闪一下最终文字
 *   3. 解码期间给 el 加 aria-hidden（#boot 是 aria-live 容器，逐帧改字会被反复播报），
 *      落定后移除，屏幕阅读器只在最终文字上播报一次
 *   4. prefers-reduced-motion: reduce 时直接显示最终文字并立即 resolve
 *   5. 同一元素重入时取消上一帧
 *
 * 乱码字池只取中文（宋体栈下全宽，行宽不抖，也不会缺字），字符取自本项目的阶段文案。
 */
(function () {
  'use strict';
  window.FX = window.FX || {};

  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const POOL = '环境检查场景准备资源加载核验完整性进入故事就绪确认待中';
  const running = new WeakMap();
  // 只对汉字/数字/拉丁字母取乱码字；标点与空格保持原样，宽度不抖
  const SCRAMBLABLE = /[0-9A-Za-z\u4e00-\u9fa5]/;

  function pick() {
    return POOL[(Math.random() * POOL.length) | 0];
  }

  function mask(ch) {
    return SCRAMBLABLE.test(ch) ? pick() : ch;
  }

  function textNodes(el) {
    const out = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) out.push(walk.currentNode);
    return out;
  }

  // target 可以是一个元素，也可以是按阅读顺序排好的元素数组：
  // 数组时整段当作一条连续文本，从左向右依次锁定（第一条字幕连「准备中...」一起解）。
  function scramble(target, ms) {
    const els = (Array.isArray(target) ? target : [target]).filter(Boolean);
    if (!els.length) return Promise.resolve();
    const el = els[0];
    const duration = typeof ms === 'number' && ms > 0 ? ms : 360;

    const before = running.get(el);
    if (before) cancelAnimationFrame(before.frame);

    const nodes = before
      ? before.nodes
      : els.reduce((acc, e) => acc.concat(textNodes(e).map((n) => ({ n: n, final: n.data }))), []);
    const final = nodes.map((x) => x.final).join('');
    if (!final) {
      running.delete(el);
      return Promise.resolve();
    }

    const settle = () => {
      for (const x of nodes) x.n.data = x.final;
      running.delete(el);
      for (const e of els) e.removeAttribute('aria-hidden');
    };

    if (still.matches) {
      settle();
      return Promise.resolve();
    }

    for (const e of els) e.setAttribute('aria-hidden', 'true');

    return new Promise((done) => {
      const started = performance.now();
      const state = { nodes: nodes, frame: 0 };

      // locked = 已锁定的位数，从左往右；其余位置每帧重取乱码字
      const paint = (locked) => {
        let left = locked;
        for (const x of nodes) {
          const keep = Math.max(0, Math.min(x.final.length, left));
          x.n.data = x.final.slice(0, keep) + Array.from(x.final.slice(keep)).map(mask).join('');
          left -= x.final.length;
        }
      };

      const step = (now) => {
        const t = Math.min(1, (now - started) / duration); // linear
        paint(Math.floor(t * final.length));
        if (t < 1) {
          state.frame = requestAnimationFrame(step);
          return;
        }
        settle();
        done();
      };

      running.set(el, state);
      paint(0); // 首帧同步落乱码
      state.frame = requestAnimationFrame(step);
    });
  }

  window.FX.scramble = scramble;
})();
