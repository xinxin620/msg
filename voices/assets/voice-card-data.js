// 音色库纯逻辑层：卡片（＝一个音色）模型、分组过滤、磁盘路径、本地索引读写。
// 零 document./window 副作用（store 走 globalThis，可 node require 单测）；视图编排在 voices.js。
(() => {
  "use strict";

  const CARDS_KEY = "manshiguang:voice:cards";
  const PROJECTS_KEY = "manshiguang:voice:projects"; // 项目登记（group 值升级：空壳项目也占位）[{name,createdAt}]
  const SIZE_KEY = "manshiguang:voice:size";
  const GROUP_KEY = "manshiguang:voice:group";
  const MAX_CARDS = 80;
  const MAX_REFS = 6; // 参考音频（克隆素材）上限，比图片工坊收紧
  const UNCLASSIFIED = "未归类";
  const DOMAIN = "voices"; // story-fs 根域键（bridge:voices / vroot:）
  const DEFAULT_TEXT_KEY = "manshiguang:voice:default-text";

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

  const uid = () => `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

  // MiniMax voice_setting.emotion 枚举（实测 openlux 网关透传生效；Gemini/OpenAI 无此参数由协议层忽略）。
  const EMOTIONS = ["happy", "sad", "angry", "fearful", "disgusted", "surprised", "neutral"];
  const P0 = (v) => String(v || "").trim();

  // 项目登记：group 值的注册表（空壳项目也占位，卡片仍各带 group 字符串——删登记不动卡片）。
  function loadProjects() {
    const bag = readJson(PROJECTS_KEY, { v: 1, projects: [] });
    const list = (Array.isArray(bag.projects) ? bag.projects : [])
      .map((p) => ({ name: safeGroup(p?.name), createdAt: Number(p?.createdAt) || 0 }))
      .filter((p) => p.name);
    return list;
  }
  function persistProjects(list) {
    return writeJson(PROJECTS_KEY, { v: 1, projects: (Array.isArray(list) ? list : []).slice(0, 40) });
  }

  // Windows 目录/文件名非法字符过滤（口径同 workshop safeTopic）。
  function safeGroup(raw) {
    let t = String(raw || "").trim();
    t = t.replace(/[\\/:*?"<>|]/g, "").replace(/\s+/g, " ").trim();
    return t.slice(0, 40);
  }

  // 卡＝一个音色：voiceId＋模型＋参数覆写＋试听文本；clips＝历次试听结果槽。
  function newCard() {
    const now = Date.now();
    return {
      id: uid(),
      group: "",            // 分组（男声/女声/角色…），落盘目录一层
      title: "",            // 音色名（留空自动取 voiceId）
      voiceId: "",          // TTS 音色 ID（MiniMax 预设 / API 列点 / 手输）
      sampleText: "",       // 试听文本（大弹层编辑）
      profileId: "",        // 语音 API 配置卡（只读自画布同键）
      model: "",            // TTS 模型（空＝配置卡默认）
      backend: "api",       // 试听后端：api＝三协议 TTS / comfy＝ComfyUI 工作流
      workflowPath: "",     // comfy 后端选中的出音频工作流
      edits: {},            // comfy 参数覆写 {nodeId:{key:value}}（capWfEdits 提交时兜底）
      offGroups: [],        // comfy 关组清单
      offSeeded: false,     // 已按文件旁路态播种过 offGroups（持久：重启丢了会让空 offGroups 错误救活静音组）
      auth: true,           // 「以画布连线为准」等价开关（workshop 同款）
      speed: "", vol: "", pitch: "", sampleRate: "", // 参数覆写（空串＝协议默认）
      clone: false,         // 定制音色标记（克隆/AI 设计产物，区别于预设/手输）
      design: false,        // 本 voiceId 来自 AI 音色设计（voice_design）
      persona: { gender: "", age: "", temperament: "", note: "" }, // 人物设定（期2 剧本分析自动填）
      designPrompt: "",     // AI 设计 tab 手输描述（持久，优先于 persona 拼接）
      designPreview: "",    // AI 设计 tab 手输预览台词（持久，优先于 sampleText）
      emotion: "",          // 默认语气（MiniMax voice_setting.emotion；空＝协议默认）
      instruction: "",      // 千问自由指令（语气/角色/方言/风格，走 input.instruction）
      refs: [],             // 参考音频 [{name, rid, size}]（blob 在 IndexedDB）
      clips: [],            // [{file, status(pending|done|failed|stopped), saved, error, params快照, starred}]
      starred: "",          // 正式样本：clips 里某条 file（story/画布取音口径）
      jobIds: [],
      status: "draft",      // draft|queued|running|done|failed|stopped
      error: "",
      createdAt: now,
      updatedAt: now,
    };
  }

  function normalize(card) {
    const base = newCard();
    const c = Object.assign({}, base, card || {});
    c.id = c.id || base.id;
    c.group = safeGroup(c.group) || "";
    c.voiceId = String(c.voiceId || "").trim();
    c.clone = !!c.clone;
    c.design = !!c.design;
    const P = c.persona && typeof c.persona === "object" ? c.persona : {};
    c.persona = {
      gender: ["男", "女"].includes(P.gender) ? P.gender : "",
      age: String(P.age || "").slice(0, 16),
      temperament: String(P.temperament || "").slice(0, 60),
      note: String(P.note || "").slice(0, 200),
    };
    c.designPrompt = String(c.designPrompt || "").slice(0, 500);
    c.designPreview = String(c.designPreview || "").slice(0, 200);
    c.emotion = EMOTIONS.includes(P0(c.emotion)) ? P0(c.emotion) : "";
    c.instruction = String(c.instruction || "").slice(0, 120);
    c.backend = c.backend === "comfy" ? "comfy" : "api";
    c.workflowPath = String(c.workflowPath || "");
    c.edits = c.edits && typeof c.edits === "object" && !Array.isArray(c.edits) ? c.edits : {};
    c.offGroups = Array.isArray(c.offGroups) ? c.offGroups.map(String) : [];
    c.offSeeded = !!c.offSeeded;
    c.auth = c.auth !== false;
    c.refs = Array.isArray(c.refs) ? c.refs.slice(0, MAX_REFS).map((r) => ({
      name: String(r?.name || "").slice(0, 120), rid: String(r?.rid || ""), size: Number(r?.size) || 0,
    })) : [];
    c.clips = Array.isArray(c.clips) ? c.clips.map((im) => ({
      file: String(im?.file || ""), status: ["pending", "done", "failed", "stopped"].includes(im?.status) ? im.status : "failed",
      saved: !!im?.saved, error: String(im?.error || ""), format: String(im?.format || "mp3"),
      params: im?.params && typeof im.params === "object" ? im.params : null, text: String(im?.text || ""),
    })) : [];
    c.starred = String(c.starred || "");
    if (c.starred && !c.clips.some((im) => im.file === c.starred && im.status === "done")) c.starred = "";
    c.jobIds = Array.isArray(c.jobIds) ? c.jobIds : [];
    for (const k of ["speed", "vol", "pitch", "sampleRate"]) c[k] = c[k] === 0 || c[k] ? String(c[k]) : "";
    return c;
  }

  // 索引落盘：blob 不进 localStorage（音频 blob 在 IndexedDB，rid 回填）；上限淘汰最老 ended 卡。
  function persistCards(cards) {
    const slim = (Array.isArray(cards) ? cards : []).map((c) => {
      const o = Object.assign({}, c);
      o.clips = (c.clips || []).map((im) => ({ file: im.file, status: im.status, saved: !!im.saved, error: im.error || "", format: im.format || "mp3", params: im.params || null, text: im.text || "" }));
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

  function sortCards(cards) {
    return cards.slice().sort((a, b) => b.updatedAt - a.updatedAt);
  }
  function groupsOf(cards) {
    const set = new Set();
    cards.forEach((c) => { if (c.group) set.add(c.group); });
    return Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"));
  }
  function filterCards(cards, group) {
    if (group === "__all__") return cards;
    if (group === "__none__") return cards.filter((c) => !c.group);
    return cards.filter((c) => c.group === group);
  }
  // 搜索命中：音色名/voiceId/试听文本任一含关键词。
  function matchSearch(card, q) {
    const k = String(q || "").trim().toLowerCase();
    if (!k) return true;
    return [card.title || autoTitle(card), card.voiceId, card.sampleText, card.group]
      .some((s) => String(s || "").toLowerCase().includes(k));
  }
  // comfy 卡没填 voiceId 也不空转：回落工作流文件名
  function autoTitle(card) {
    return String(card?.voiceId || "").trim()
      || (card?.backend === "comfy" ? wfBaseName(card.workflowPath) : "")
      || "未命名音色";
  }
  function wfBaseName(path) {
    return String(path || "").split("/").filter(Boolean).pop() || "";
  }

  // 磁盘布局：<sub>/音色/<分组>/<卡id>/voice-N.mp3 ＋ 同夹 音色.md；未归类＝音色/未归类/。
  function cardDirRel(sub, card) {
    const group = safeGroup(card.group) || UNCLASSIFIED;
    const head = sub ? sub + "/" : "";
    return `${head}音色/${group}/${card.id}`;
  }
  function relToken(sub, rel) {
    // vroot: + 根相对路径（rootRelToken 等价，data 层不引 story-fs 故就地拼）
    return "vroot:" + String(rel || "").replace(/^\/+/, "");
  }
  // 同卡重跑不覆盖：voice-N 递增取空名。
  function nextClipName(taken, base, ext) {
    const e = ext || "mp3";
    let name = `${base}.${e}`;
    let i = 2;
    const lower = new Set((taken || []).map((x) => String(x).toLowerCase()));
    while (lower.has(name.toLowerCase())) { name = `${base}-${i}.${e}`; i += 1; }
    return name;
  }
  function extFromMime(mime) {
    const m = String(mime || "").toLowerCase();
    if (/wav/.test(m)) return "wav";
    if (/ogg/.test(m)) return "ogg";
    if (/flac/.test(m)) return "flac";
    if (/m4a|mp4/.test(m)) return "m4a";
    if (/aac/.test(m)) return "aac";
    if (/opus/.test(m)) return "opus";
    return "mp3";
  }
  function extFromFormat(fmt) {
    const f = String(fmt || "").toLowerCase();
    if (/wav/.test(f)) return "wav";
    if (/flac/.test(f)) return "flac";
    if (/opus/.test(f)) return "opus"; // opus 须在 ogg 前：audio/ogg 容器常装 opus
    if (/ogg/.test(f)) return "ogg";
    if (/m4a|mp4/.test(f)) return "m4a";
    if (/aac/.test(f)) return "aac";
    return "mp3";
  }

  const STATUS_TEXT = { draft: "草稿", queued: "排队中", running: "合成中", done: "已完成", failed: "失败", stopped: "已停止" };

  function countDone(card) { return (card.clips || []).filter((im) => im.status === "done").length; }
  function countTotal(card) { return (card.clips || []).length; }

  const api = {
    CARDS_KEY, PROJECTS_KEY, SIZE_KEY, GROUP_KEY, DEFAULT_TEXT_KEY, MAX_CARDS, MAX_REFS, UNCLASSIFIED, DOMAIN, STATUS_TEXT, EMOTIONS,
    uid, safeGroup, newCard, normalize, persistCards, loadCards, pruneCards, loadProjects, persistProjects,
    sortCards, groupsOf, filterCards, matchSearch, autoTitle, cardDirRel, relToken,
    nextClipName, extFromMime, extFromFormat, countDone, countTotal, wfBaseName,
    // persona → voice_design 的音色描述文本（设计提示词同源，避免两处漂移）
    designPrompt(card) {
      const p = card?.persona || {};
      const parts = [];
      if (p.gender) parts.push(`${p.gender}声`);
      if (p.age) parts.push(`${p.age}岁`);
      if (p.temperament) parts.push(p.temperament);
      if (p.note) parts.push(p.note);
      return parts.join("，");
    },
  };

  if (typeof window !== "undefined") window.__MS_VOICE_CARDS__ = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
