// 图片工坊纯逻辑层：卡片模型、命名、主题过滤、磁盘路径、本地索引读写。
// 零 document./window 副作用（store 走 globalThis，可 node require 单测）；视图编排在 workshop.js。
(() => {
  "use strict";

  const CARDS_KEY = "manshiguang:workshop:cards";
  const SIZE_KEY = "manshiguang:workshop:size";
  const TOPIC_KEY = "manshiguang:workshop:topic";
  const MAX_CARDS = 80;
  const MAX_REFS = 12;
  const UNCLASSIFIED = "未归类";
  const DOMAIN = "workshop"; // story-fs 根域键（bridge:workshop / wroot:）

  const store = () => globalThis.localStorage || null;
  function readJson(key, fallback) {
    const s = store();
    if (!s) return fallback;
    try {
      const v = JSON.parse(s.getItem(key) || "null");
      return v && typeof v === "object" ? v : fallback;
    } catch (_) { return fallback; }
  }
  function writeJson(key, val) {
    const s = store();
    if (!s) return false;
    try { s.setItem(key, JSON.stringify(val)); return true; } catch (_) { return false; }
  }

  const uid = () => `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

  // Windows 目录/文件名非法字符过滤（口径同 story.js safeProjectName，工坊不载 story.js 故自持一份）。
  function safeTopic(raw) {
    let t = String(raw || "").trim();
    t = t.replace(/[\\/:*?"<>|]/g, "").replace(/\s+/g, " ").trim();
    return t.slice(0, 40);
  }

  function newCard() {
    const now = Date.now();
    return {
      id: uid(),
      topic: "",
      title: "",
      prompt: "",
      backend: "comfy", // comfy | api
      workflowPath: "",
      wfSel: "",        // 选择器 token：`tpl:<id>@<n>`＝虚拟模板（workflowPath 恒为解析后的真实 path）
      offGroups: [],
      offSeeded: false, // 关组清单是否已按文件旁路态播种（导演台同口径：没播种空 offGroups 会错误救活旁路组）
      auth: true,       // 以传入素材为准（清工作流自带媒体/文本模板），关＝按工作流原样
      edits: {},        // paramEdits：{"节点id":{"键":值}}（ComfyUI 工作流参数）
      ratio: "",        // API 后端比例
      imageSize: "",    // API 后端分辨率档
      profileId: "",    // API 后端选中的中转
      model: "",        // API 后端选中的模型
      refs: [],         // [{name, dataUrl?}] 仅记名字/预览，重开显「需重新上传」
      extras: [],       // 结果排手动挂的本地素材 [{name, rid}]（仅展示，不参与生成）
      images: [],       // [{file, status(pending|done|failed|stopped), url?, error?}]
      jobIds: [],       // 关联台账行（每出一张一行）
      status: "draft",  // draft|queued|running|done|failed|stopped
      error: "",
      createdAt: now,
      updatedAt: now,
    };
  }

  function normalize(card) {
    const base = newCard();
    const c = Object.assign({}, base, card || {});
    c.id = c.id || base.id;
    c.topic = safeTopic(c.topic) || "";
    c.backend = c.backend === "api" ? "api" : "comfy";
    delete c.count;
    c.refs = Array.isArray(c.refs) ? c.refs.slice(0, MAX_REFS) : [];
    c.extras = Array.isArray(c.extras) ? c.extras.slice(0, MAX_REFS) : [];
    c.images = Array.isArray(c.images) ? c.images : [];
    c.jobIds = Array.isArray(c.jobIds) ? c.jobIds : [];
    c.edits = c.edits && typeof c.edits === "object" ? c.edits : {};
    c.offGroups = Array.isArray(c.offGroups) ? c.offGroups : [];
    c.offSeeded = !!c.offSeeded;
    c.wfSel = typeof c.wfSel === "string" ? c.wfSel : "";
    c.auth = c.auth !== false;
    return c;
  }

  // 索引落盘：只存可序列化字段（blob 不进 localStorage），上限淘汰最老的 done/failed/stopped 卡。
  function persistCards(cards) {
    const slim = (Array.isArray(cards) ? cards : []).map((c) => {
      const o = Object.assign({}, c);
      // blob 不进 localStorage：参考图留名字+rid（blob 在 IndexedDB，boot 时按 rid 回填），结果图留 file/saved
      o.refs = (c.refs || []).map((r) => ({ name: r.name, rid: r.rid || "" }));
      o.extras = (c.extras || []).map((r) => ({ name: r.name, rid: r.rid || "" }));
      // prompt＝该轮生成时的提示词快照（换词再生成后仍可回看每张图的旧词）
      o.images = (c.images || []).map((im) => ({ file: im.file, status: im.status, saved: !!im.saved, error: im.error || "", prompt: im.prompt || "" }));
      return o;
    });
    return writeJson(CARDS_KEY, { v: 1, cards: pruneCards(slim) });
  }
  function loadCards() {
    const bag = readJson(CARDS_KEY, { v: 1, cards: [] });
    return (Array.isArray(bag.cards) ? bag.cards : []).map(normalize);
  }
  function pruneCards(cards) {
    if (cards.length <= MAX_CARDS) return cards;
    const ended = (c) => c.status === "done" || c.status === "failed" || c.status === "stopped";
    const sorted = cards.slice().sort((a, b) => (ended(a) === ended(b) ? b.updatedAt - a.updatedAt : ended(a) ? 1 : -1));
    return sorted.slice(0, MAX_CARDS).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  // 排序：更新时间倒序（时间线感）。
  function sortCards(cards) {
    return cards.slice().sort((a, b) => b.updatedAt - a.updatedAt);
  }
  function topicsOf(cards) {
    const set = new Set();
    cards.forEach((c) => { if (c.topic) set.add(c.topic); });
    return Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"));
  }
  function filterCards(cards, topic) {
    if (topic === "__all__") return cards;
    if (topic === "__none__") return cards.filter((c) => !c.topic);
    return cards.filter((c) => c.topic === topic);
  }

  // 搜索命中：按标题比对（大小写无关）；空标题回落自动取提示词首行，让没起名的卡也能按词搜到。
  function matchSearch(card, q) {
    const k = String(q || "").trim().toLowerCase();
    if (!k) return true;
    const t = (card.title || autoTitle(card.prompt)).toLowerCase();
    return t.includes(k);
  }

  // 结果图自动标题：取提示词首行前 24 字，退「未命名」。
  function autoTitle(prompt) {
    const line = String(prompt || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0] || "";
    return line.slice(0, 24) || "未命名";
  }

  // 磁盘布局：<sub>/出图/<主题>/<卡id>/<名>.png ＋ 同夹 记录.md；未归类＝出图/未归类/。
  function cardDirRel(sub, card) {
    const topic = safeTopic(card.topic) || UNCLASSIFIED;
    const head = sub ? sub + "/" : "";
    return `${head}出图/${topic}/${card.id}`;
  }
  function relToken(sub, rel) {
    // wroot: + 根相对路径（rootRelToken 等价，data 层不引 story-fs 故就地拼）
    return "wroot:" + String(rel || "").replace(/^\/+/, "");
  }
  // 同卡重跑不覆盖：base.png 占用则 base-2.png…（对齐 story nextAssetName 口径）。
  function nextImageName(taken, base, ext) {
    const e = ext || "png";
    let name = `${base}.${e}`;
    let i = 2;
    const lower = new Set((taken || []).map((x) => String(x).toLowerCase()));
    while (lower.has(name.toLowerCase())) { name = `${base}-${i}.${e}`; i += 1; }
    return name;
  }
  function extFromMime(mime) {
    const m = String(mime || "");
    if (/jpe?g/i.test(m)) return "jpg";
    if (/webp/i.test(m)) return "webp";
    if (/gif/i.test(m)) return "gif";
    return "png";
  }

  // 卡片状态与台账 status 互转（台账无 draft，draft 卡不进台账）。
  const STATUS_TEXT = { draft: "草稿", queued: "排队中", running: "生成中", done: "已完成", failed: "失败", stopped: "已停止" };

  function countDone(card) { return (card.images || []).filter((im) => im.status === "done").length; }
  function countTotal(card) { return (card.images || []).length; }

  const api = {
    CARDS_KEY, SIZE_KEY, TOPIC_KEY, MAX_CARDS, MAX_REFS, UNCLASSIFIED, DOMAIN, STATUS_TEXT,
    uid, safeTopic, newCard, normalize, persistCards, loadCards, pruneCards,
    sortCards, topicsOf, filterCards, matchSearch, autoTitle, cardDirRel, relToken,
    nextImageName, extFromMime, countDone, countTotal,
  };

  if (typeof window !== "undefined") window.__MS_WORKSHOP_DATA__ = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
