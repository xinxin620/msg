// publish-data.js：视频发布页的纯逻辑/存储层（window.__MS_PUBLISH__）。
// 真相源＝localStorage（草稿/账号/历史），无服务端落库；键位登记见 docs/keys.md，机制见 docs/publish.md。
// 半自动口径：本页不发请求给平台，只备稿 + 复制文案 + 打开平台上传页。
(() => {
  "use strict";

  const K = {
    drafts: "manshiguang:publish:drafts",
    accounts: "manshiguang:publish:accounts",
    history: "manshiguang:publish:history",
    size: "manshiguang:publish:size",
    tab: "manshiguang:publish:tab",
    lastVideo: "manshiguang:publish:last-video",
  };
  const LIMITS = { drafts: 60, accounts: 30, history: 200 };
  const TABS = [
    { id: "overview", label: "工作概览" },
    { id: "compose", label: "视频发布" },
    { id: "drafts", label: "草稿箱" },
    { id: "history", label: "发布历史" },
    { id: "calendar", label: "发布日历" },
    { id: "accounts", label: "账号管理" },
  ];
  // 上传页＝各站创作者后台的公开入口，能改（账号卡上可覆写）；平台侧不接 API，不发请求。
  const PLATFORMS = [
    { id: "douyin", label: "抖音", upload: "https://creator.douyin.com/" },
    { id: "kuaishou", label: "快手", upload: "https://cp.kuaishou.com/article/publish/video" },
    { id: "shipinhao", label: "视频号", upload: "https://channels.weixin.qq.com/platform/post/create" },
    { id: "bilibili", label: "哔哩哔哩", upload: "https://member.bilibili.com/platform/upload/video/frame" },
    { id: "xiaohongshu", label: "小红书", upload: "https://creator.xiaohongshu.com/publish/publish" },
    { id: "other", label: "其它", upload: "" },
  ];
  const platformLabel = (id) => (PLATFORMS.find((p) => p.id === id) || {}).label || id || "未选平台";

  function uid(prefix) {
    return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  }
  function readJson(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : null;
      return Array.isArray(parsed) ? parsed : fallback;
    } catch (_) {
      return fallback;
    }
  }
  function writeJson(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (_) {
      return false; // 隐私模式/配额满：调用方 toast，不静默当成功
    }
  }
  function trim(list, max) {
    if (list.length <= max) return list;
    // 淘汰最老：已完成的先走，其次按时间
    const done = list.filter((x) => x.publishedAt || x.endedAt);
    const rest = list.filter((x) => !(x.publishedAt || x.endedAt));
    return rest.concat(done).slice(-max);
  }

  const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD（同 app.js beijingDate 口径）

  function newDraft(patch) {
    return {
      id: uid("d"),
      title: "",
      desc: "",
      tags: "",
      video: null, // {src:"fsa"|"canvas"|"local", name, path, token, root, rel, size, mtime, lid}
      accounts: [],
      scheduleDate: "",
      publishedAt: 0,
      publishedVia: [],
      note: "",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      ...patch,
    };
  }
  function draftStatus(d) {
    if (d.publishedAt) return "published";
    return d.scheduleDate ? "scheduled" : "draft";
  }

  function loadDrafts() {
    return readJson(K.drafts, []).filter((d) => d && d.id);
  }
  function saveDrafts(list) {
    return writeJson(K.drafts, trim(list, LIMITS.drafts));
  }
  function upsertDraft(draft) {
    const list = loadDrafts();
    const i = list.findIndex((d) => d.id === draft.id);
    const next = { ...draft, updatedAt: Date.now() };
    if (i >= 0) list[i] = next;
    else list.unshift(next);
    return { ok: saveDrafts(list), list };
  }
  function removeDraft(id) {
    const list = loadDrafts().filter((d) => d.id !== id);
    return { ok: saveDrafts(list), list };
  }

  function newAccount(patch) {
    return { id: uid("a"), platform: "douyin", name: "", home: "", upload: "", note: "", ...patch };
  }
  function loadAccounts() {
    return readJson(K.accounts, []).filter((a) => a && a.id);
  }
  function saveAccounts(list) {
    return writeJson(K.accounts, trim(list, LIMITS.accounts));
  }
  function upsertAccount(account) {
    const list = loadAccounts();
    const i = list.findIndex((a) => a.id === account.id);
    if (i >= 0) list[i] = account;
    else list.push(account);
    return { ok: saveAccounts(list), list };
  }
  function removeAccount(id) {
    const list = loadAccounts().filter((a) => a.id !== id);
    return { ok: saveAccounts(list), list };
  }
  // 一键铺常用平台（站点根预填，名称留空待用户填）
  function seedAccounts() {
    const have = loadAccounts();
    const added = [];
    PLATFORMS.filter((p) => p.upload && !have.some((a) => a.platform === p.id)).forEach((p) => {
      const acc = newAccount({ platform: p.id, name: p.label, upload: p.upload });
      have.push(acc);
      added.push(acc);
    });
    return { ok: saveAccounts(have), list: have, added };
  }

  function loadHistory() {
    return readJson(K.history, []).filter((h) => h && h.id);
  }
  function addHistory(entry) {
    const list = loadHistory();
    list.unshift({ id: uid("h"), at: Date.now(), ...entry });
    return { ok: writeJson(K.history, trim(list, LIMITS.history)), list };
  }
  function removeHistory(id) {
    const list = loadHistory().filter((h) => h.id !== id);
    return { ok: writeJson(K.history, list), list };
  }

  // 发布文本＝标题 + 空行 + 简介 + 话题（话题串按空白拆，补 # 前缀）
  function composeText(draft) {
    const tags = String(draft.tags || "").split(/[\s,，、#]+/).filter(Boolean).map((t) => `#${t}`).join(" ");
    return [String(draft.title || "").trim(), String(draft.desc || "").trim(), tags].filter(Boolean).join("\n\n");
  }

  const readSize = () => {
    try {
      return window.localStorage.getItem(K.size) || "standard";
    } catch (_) {
      return "standard";
    }
  };
  const writeSize = (v) => { try { window.localStorage.setItem(K.size, v); } catch (_) {} };
  const readTab = () => {
    try {
      const t = window.localStorage.getItem(K.tab) || "overview";
      return TABS.some((x) => x.id === t) ? t : "overview";
    } catch (_) {
      return "overview";
    }
  };
  const writeTab = (v) => { try { window.localStorage.setItem(K.tab, v); } catch (_) {} };
  const readLastVideo = () => {
    try {
      const raw = window.localStorage.getItem(K.lastVideo);
      const v = raw ? JSON.parse(raw) : null;
      return v && v.name ? v : null;
    } catch (_) {
      return null;
    }
  };
  const writeLastVideo = (v) => { try { window.localStorage.setItem(K.lastVideo, JSON.stringify(v || null)); } catch (_) {} };

  // 月格数据（周一为首列）：返回 6×7 的日期数组 + 月名
  function buildMonth(year, month) {
    const first = new Date(year, month, 1);
    const offset = (first.getDay() + 6) % 7; // 周一=0
    const start = new Date(year, month, 1 - offset);
    const cells = [];
    for (let i = 0; i < 42; i += 1) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      cells.push({ key: d.toLocaleDateString("en-CA"), day: d.getDate(), inMonth: d.getMonth() === month });
    }
    return cells;
  }

  window.__MS_PUBLISH__ = {
    K, LIMITS, TABS, PLATFORMS, platformLabel, uid, today,
    newDraft, draftStatus, loadDrafts, saveDrafts, upsertDraft, removeDraft,
    newAccount, loadAccounts, upsertAccount, removeAccount, seedAccounts,
    loadHistory, addHistory, removeHistory,
    composeText, readSize, writeSize, readTab, writeTab, readLastVideo, writeLastVideo, buildMonth,
  };
})();
