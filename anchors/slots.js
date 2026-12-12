/**
 * SLOTS · 存档数据层（三槽）
 *
 * 职责只有存储与格式校验，不碰剧情、不碰 DOM：
 *   - 存 localStorage：一个键放三槽，避免碎片键；结构与字段见下
 *   - 只做格式层校验（schema / v / n / id / 结构 / 槽内取值范围）
 *   - 剧情层校验（at 是否真在章节索引里）由调用方通过 ctx 传进来，本文件不认识章节
 *
 * 数据结构：
 *   { schema: 1, v: <数据集版本>, n: <幕数>, slots: [slot|null, slot|null, slot|null] }
 *   slot = { id, t, at, far, end, sk }
 *     id  槽号 1..3，必须与所在下标 +1 一致
 *     t   保存时间（ms）
 *     at  已读最大幕 id（回到这一幕顶部）
 *     far 解锁最远幕 order（max(历史最远, 本次最远, at 的 order)）
 *     end null | "dead" | "end"
 *     sk  跳过幕的 order 数组（不可由别的字段推导）
 *
 * 契约：由 anchors/anchors.js 按需注入（首屏不加载）；只对外暴露 window.SLOTS。
 *   localStorage 不可用（隐私模式 / 配额满）时 load() 返回空结构、save() 返回 false，绝不抛。
 */
(function () {
  'use strict';

  const KEY = 'novel-memorial:slots';
  const SCHEMA = 1;
  const SLOT_COUNT = 3;
  const END_VALUES = [null, 'dead', 'end'];

  function blank() {
    return { schema: SCHEMA, v: '', n: 0, slots: [null, null, null] };
  }

  /** 读整份存档表；任何异常都退化成空表，调用方不用自己 try */
  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return blank();
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object') return blank();
      const slots = Array.isArray(data.slots) ? data.slots.slice(0, SLOT_COUNT) : [];
      while (slots.length < SLOT_COUNT) slots.push(null);
      return {
        schema: Number(data.schema) || 0,
        v: String(data.v == null ? '' : data.v),
        n: Number(data.n) || 0,
        slots: slots
      };
    } catch (e) {
      return blank();
    }
  }

  /** 写某槽：整表重写，其余槽与元数据原样带过去 */
  function save(id, slot, meta) {
    const table = load();
    table.schema = SCHEMA;
    table.v = String((meta && meta.v) || '');
    table.n = Number((meta && meta.n) || 0);
    table.slots[id - 1] = slot;
    try {
      localStorage.setItem(KEY, JSON.stringify(table));
      return true;
    } catch (e) {
      return false; // 隐私模式 / 配额满：由调用方提示，不崩
    }
  }

  /** 删某槽：槽位清空、其余原样带过去；与 save 同一套整表重写 */
  function remove(id) {
    const table = load();
    table.slots[id - 1] = null;
    try {
      localStorage.setItem(KEY, JSON.stringify(table));
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * 格式层校验。ctx 由调用方给：
   *   { hasChapter(id) -> bool, orderOf(id) -> number, maxOrder -> number }
   * 返回 { ok:true } 或 { ok:false, reason:'corrupt' }
   */
  function validate(slot, ctx) {
    const bad = { ok: false, reason: 'corrupt' };
    if (!slot || typeof slot !== 'object') return bad;
    if (!Number.isInteger(slot.id) || slot.id < 1 || slot.id > SLOT_COUNT) return bad;
    if (typeof slot.t !== 'number' || !isFinite(slot.t)) return bad;
    if (typeof slot.at !== 'string' || !slot.at) return bad;
    if (!END_VALUES.includes(slot.end === undefined ? null : slot.end)) return bad;

    const maxOrder = Number(ctx && ctx.maxOrder) || 0;
    if (!(maxOrder > 0)) return bad;
    if (!Number.isInteger(slot.far) || slot.far < 1 || slot.far > maxOrder) return bad;
    if (!ctx || typeof ctx.hasChapter !== 'function' || !ctx.hasChapter(slot.at)) return bad;

    const atOrder = Number(ctx.orderOf(slot.at)) || 0;
    if (!(atOrder > 0) || atOrder > maxOrder) return bad;
    if (slot.far < atOrder) return bad; // 解锁进度不可能落后于已读位置

    if (!Array.isArray(slot.sk)) return bad;
    const seen = new Set();
    for (const o of slot.sk) {
      if (!Number.isInteger(o) || o < 1 || o > maxOrder) return bad;
      if (o === atOrder) return bad; // 停留点是已读幕，不可能是跳过幕
      if (seen.has(o)) return bad;
      seen.add(o);
    }
    return { ok: true };
  }

  window.SLOTS = { KEY, SCHEMA, SLOT_COUNT, load, save, remove, validate, blank };
})();
