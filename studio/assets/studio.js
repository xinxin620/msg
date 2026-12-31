(() => {
  "use strict";

  const VERSION = "20261227-3";
  const BRIDGE_DB = "manshiguang-canvas-bridge";
  const DB_VERSION = 1;
  const STORE = "directoryHandles";
  const STATE_KEY = "manshiguang:studio";

  const WORKSPACES = [
    {
      id: "canvas",
      label: "画布",
      tagline: "节点工作流编排",
      kicker: "CANVAS",
      icon: "icon-canvas",
      type: "frame",
      url: "../canvas/index.html?v=" + VERSION,
      state: "在线",
    },
    {
      id: "assets",
      label: "姿势库",
      tagline: "人物、服装、姿势素材库",
      kicker: "ASSET ATELIER",
      icon: "icon-assets",
      type: "frame",
      url: "../gallery/index.html?v=" + VERSION + "&embed=1&host=studio&tab=poses",
      state: "在线",
      tabs: [
        { value: "poses", label: "姿势" },
        { value: "costumes", label: "服装" },
        { value: "portraits", label: "人像" },
      ],
    },
    {
      id: "workshop",
      label: "图片工坊",
      tagline: "提示词卡片，一次多张出图",
      kicker: "IMAGE WORKSHOP",
      icon: "icon-image",
      type: "frame",
      url: "../workshop/index.html?v=" + VERSION + "&host=studio",
      state: "在线",
    },
    {
      id: "voices",
      label: "音色库",
      tagline: "音色卡逐版试听，正式样本自动落盘",
      kicker: "VOICE LIBRARY",
      icon: "icon-voice",
      type: "frame",
      // 同 workshop：不在 story-fs HOST 名单，同源 iframe 本帧直弹 picker（授权落 vroot: 域，与设置页同记录）
      url: "../voices/index.html?v=" + VERSION + "&host=studio",
      state: "在线",
    },
    {
      id: "story",
      label: "剧情导演台",
      tagline: "大纲、剧本、分镜脚本",
      kicker: "STORY DESK",
      icon: "icon-story",
      type: "frame",
      url: "../story/index.html?v=" + VERSION + "&host=story",
      state: "在线",
    },
    {
      id: "human",
      label: "数字人视频",
      tagline: "对口型、MV：一条音频切成段逐段出片",
      kicker: "MOTION STUDIO",
      icon: "icon-human",
      type: "frame",
      // host=motion：story-fs 的嵌入协议按 host 名单分流目录授权到顶层窗口（协议名带 story 是历史包袱）
      url: "../motion/index.html?v=" + VERSION + "&host=motion",
      state: "在线",
    },
    {
      id: "game",
      label: "游戏中心",
      tagline: "看背影识人等小游戏",
      kicker: "GAME CENTER",
      icon: "icon-trophy",
      type: "frame",
      // 版本串随 game/index.html 自身（同 publish/stocks 口径），不绑 studio VERSION，避免 game 改动因外层 URL 未变而读到旧 iframe 缓存
      url: "../game/index.html?v=20261231-1&host=studio",
      state: "在线",
    },
    {
      id: "publish",
      label: "视频发布",
      tagline: "备稿、排期，一键带到平台上传页",
      kicker: "PUBLISH DESK",
      icon: "icon-publish",
      type: "frame",
      allow: "clipboard-write; popups",
      // 半自动：不发平台请求，只复制文案 + 新标签打开上传页（故 iframe 需 allow popups）
      url: "../publish/index.html?v=20261226-4&host=studio",
      state: "在线",
    },
    {
      id: "stocks",
      label: "股票分析",
      tagline: "自选行情、K线分时与 AI 走势解读",
      kicker: "STOCK DESK",
      icon: "icon-stock",
      type: "frame",
      url: "../stocks/index.html?v=20261227-3&host=studio",
      state: "在线",
    },
    {
      id: "media",
      label: "素材管理",
      tagline: "画布/导演台/数字人素材统一浏览与回收",
      kicker: "MEDIA SHELF",
      icon: "icon-media",
      type: "frame",
      // 与主站 #media 共用 media/ 独立页；不在 story-fs HOST 名单，同源 iframe 本帧直读授权记录
      url: "../media/index.html?v=" + VERSION + "&host=studio",
      state: "在线",
    },
    {
      id: "queue",
      label: "任务队列",
      tagline: "跨模块生成台账：停止、重试、清理",
      kicker: "TASK QUEUE",
      icon: "icon-task",
      type: "frame",
      url: "../tasks/index.html?v=" + VERSION + "&host=studio",
      state: "在线",
    },
    {
      id: "templates",
      label: "工作流模板",
      tagline: "同类工作流整合成卡，配参数白名单",
      kicker: "WF TEMPLATES",
      icon: "icon-tpl",
      type: "frame",
      url: "../templates/index.html?v=" + VERSION + "&host=studio",
      state: "在线",
    },
    {
      id: "settings",
      label: "设置",
      tagline: "API设置，后续其它设置统一入口",
      kicker: "SETTINGS",
      icon: "icon-settings",
      type: "frame",
      // host=settings：根授权在 frame 内手势链直弹（见 docs/story.md）；此参数只供项目目录授权走顶层代理
      url: "../canvas/settings.html?v=" + VERSION + "&host=settings",
      state: "在线",
    },
  ];

  const railList = document.getElementById("railList");
  const stageFrame = document.getElementById("stageFrame");
  const stageBoot = document.getElementById("stageBoot");
  const stageNote = document.getElementById("stageNote");
  const stageNoteText = document.getElementById("stageNoteText");
  const barKicker = document.getElementById("barKicker");
  const barTitle = document.getElementById("barTitle");
  const barDesc = document.getElementById("barDesc");
  const refreshBtn = document.getElementById("refreshBtn");
  const openTabBtn = document.getElementById("openTabBtn");
  const studioBar = document.getElementById("studioBar");
  const soonTemplate = document.getElementById("soonTemplate");

  const frames = new Map();
  let activeId = "";
  // 进入「设置」前的工作区，供设置页「返回」切回（story 徽标跳转即记 story）。
  let settingsReturnId = "";

  function findWorkspace(id) {
    return WORKSPACES.find((item) => item.id === id) || null;
  }

  function readState() {
    try {
      return JSON.parse(localStorage.getItem(STATE_KEY) || "{}") || {};
    } catch (_) {
      return {};
    }
  }

  function writeState(patch) {
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify({ ...readState(), ...patch }));
    } catch (_) {
      /* 隐私模式下 localStorage 可能不可用，忽略 */
    }
  }

  function buildUrl(workspace, tab) {
    if (workspace.id !== "assets") return workspace.url;
    return "../gallery/index.html?v=" + VERSION + "&embed=1&host=studio&tab=" + encodeURIComponent(tab || "poses");
  }

  function renderRail() {
    railList.replaceChildren();
    WORKSPACES.forEach((workspace) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "rail-item" + (workspace.id === activeId ? " is-active" : "");
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", String(workspace.id === activeId));
      button.dataset.workspace = workspace.id;

      const icon = document.createElement("span");
      icon.className = "item-icon";
      icon.innerHTML = '<svg class="icon"><use href="#' + workspace.icon + '"></use></svg>';

      const body = document.createElement("span");
      body.className = "item-body";
      const strong = document.createElement("strong");
      strong.textContent = workspace.label;
      const small = document.createElement("small");
      small.textContent = workspace.tagline;
      body.append(strong, small);

      const tag = document.createElement("span");
      tag.className = "item-tag";
      tag.textContent = workspace.state;

      button.append(icon, body, tag);
      button.addEventListener("click", () => activate(workspace.id));
      railList.appendChild(button);
    });
  }

  function renderBar(workspace) {
    // 画布/设置/剧情导演台/工坊/音色库自带整页标题栏，外壳这一行是重复信息：整行收起，
    // 舞台区用 flex:1 自动占满，其它 tab（姿势库）保持原样。
    // story/数字人 顶栏自带「返回 + 首页」，重载走 Ctrl+R，与 settings 同口径。
    if (studioBar) studioBar.hidden = ["canvas", "settings", "story", "media", "queue", "human", "workshop", "voices", "publish", "stocks"].includes(workspace.id);
    barKicker.textContent = workspace.kicker;
    barTitle.textContent = workspace.label;
    barDesc.textContent = workspace.tagline;
  }

  function ensureFrame(workspace) {
    let entry = frames.get(workspace.id);
    if (entry) return entry;

    const iframe = document.createElement("iframe");
    iframe.title = workspace.label + " 工作区";
    iframe.src = buildUrl(workspace, readState().assetTab);
    // 默认只放开剪贴板写入；workspace.allow 按需追加（publish 要 window.open 开平台上传页，缺 popups 会被静默拦）
    iframe.setAttribute("allow", workspace.allow || "clipboard-write");

    const wrapper = document.createElement("div");
    wrapper.className = "stage-frame";
    wrapper.style.display = "none";
    wrapper.appendChild(iframe);
    stageFrame.parentElement.appendChild(wrapper);

    entry = { wrapper, iframe, ready: false };
    iframe.addEventListener("load", () => {
      entry.ready = true;
      if (activeId === workspace.id) setBootReady();
    });
    frames.set(workspace.id, entry);
    return entry;
  }

  function setBootReady() {
    stageBoot.dataset.ready = "true";
  }

  function showSoon(workspace) {
    const node = soonTemplate.content.cloneNode(true);
    const root = node.querySelector(".soon");
    root.querySelector("[data-slot=title]").textContent = workspace.label;
    root.querySelector("[data-slot=tagline]").textContent = workspace.tagline;
    root.querySelector("[data-slot=state]").textContent = workspace.state + " · 结构已就位";
    root.querySelector("[data-slot=icon]").innerHTML =
      '<svg class="icon"><use href="#' + workspace.icon + '"></use></svg>';
    root.querySelector("[data-slot=purpose]").textContent = workspace.purpose;
    ["inputs", "outputs"].forEach((slot) => {
      const list = root.querySelector("[data-slot=" + slot + "]");
      list.replaceChildren();
      workspace[slot].forEach((text) => {
        const li = document.createElement("li");
        li.textContent = text;
        list.appendChild(li);
      });
    });
    root.querySelector("[data-slot=relation]").textContent = workspace.relation;
    const foot = root.querySelector("[data-slot=foot]");
    foot.textContent =
      "这个工作区还没有接入生成能力。当前可以先在";
    const link = document.createElement("a");
    link.href = "#";
    link.textContent = workspace.id === "assets" ? "画布" : "画布与姿势库";
    link.addEventListener("click", (event) => {
      event.preventDefault();
      activate(workspace.id === "assets" ? "canvas" : "canvas");
    });
    foot.append(link, " 里继续实际创作。");
    return root;
  }

  function activate(id, options) {
    const workspace = findWorkspace(id);
    if (!workspace) return;
    // 切进设置前记下来源工作区（重复切设置不覆盖，返回后仍回原处）。
    if (id === "settings" && activeId && activeId !== "settings") settingsReturnId = activeId;
    activeId = id;
    writeState({ workspace: id });
    if (!options || !options.keepHash) {
      try {
        history.replaceState(null, "", "#" + id);
      } catch (_) {
        /* file:// 下可能受限 */
      }
    }

    renderRail();
    renderBar(workspace);
    stageNote.hidden = true;
    stageBoot.dataset.ready = "false";
    stageBoot.querySelector("#bootLabel").textContent = "正在准备「" + workspace.label + "」…";

    frames.forEach((entry, key) => {
      entry.wrapper.style.display = key === id ? "" : "none";
    });

    if (workspace.type === "frame") {
      soonHost().replaceChildren();
      const entry = ensureFrame(workspace);
      entry.wrapper.style.display = "";
      if (entry.ready) setBootReady();
      else window.setTimeout(setBootReady, 14000);
      if (id === "settings") {
        if (entry.ready) pushSettingsBackTarget();
        else entry.iframe.addEventListener("load", () => window.setTimeout(pushSettingsBackTarget, 300), { once: true });
      }
    } else {
      const host = soonHost();
      host.replaceChildren(showSoon(workspace));
      host.style.display = "";
      setBootReady();
    }
  }

  function soonHost() {
    let host = stageFrame.querySelector(".soon-host");
    if (!host) {
      host = document.createElement("div");
      host.className = "stage-frame soon-host";
      stageFrame.appendChild(host);
    }
    return host;
  }

  function switchAssetTab(tab) {
    writeState({ assetTab: tab });
    barSeg.querySelectorAll("button").forEach((button, index) => {
      const workspace = findWorkspace("assets");
      button.className = workspace.tabs[index].value === tab ? "is-active" : "";
    });
    const entry = frames.get("assets");
    if (!entry || !entry.ready) return;
    try {
      entry.iframe.contentWindow.postMessage(
        { source: "manshiguang-asset-host", type: "switch-tab", tab },
        window.location.origin,
      );
    } catch (_) {
      entry.iframe.src = buildUrl(findWorkspace("assets"), tab);
    }
  }

  /* ===== 授权记录：与画布共享的 IndexedDB（项目目录代理仍用；根授权 chip 已移除） ===== */
  function openBridgeDb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error("当前浏览器不支持 IndexedDB"));
        return;
      }
      const request = indexedDB.open(BRIDGE_DB, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("无法打开授权数据库"));
    });
  }

  function notifyDirectoryChanged() {
    const payload = { source: "manshiguang-studio", type: "directory-changed" };
    frames.forEach((entry) => {
      try {
        entry.iframe.contentWindow.postMessage(payload, window.location.origin);
      } catch (_) { /* iframe 已卸载 */ }
    });
    try {
      if (typeof BroadcastChannel === "function") {
        const channel = new BroadcastChannel("manshiguang-canvas-bridge");
        channel.postMessage(payload);
        channel.close();
      }
    } catch (_) { /* 不支持 BroadcastChannel */ }
  }

  function makeToken(handle) {
    const id = window.crypto?.randomUUID
      ? window.crypto.randomUUID()
      : Date.now() + "-" + Math.random().toString(36).slice(2, 12);
    return "webdir:" + id + ":" + encodeURIComponent(handle.name || "assets");
  }

  function putRecords(db, pairs) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      pairs.forEach((pair) => tx.objectStore(STORE).put(pair.value, pair.key));
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("写入授权记录失败"));
      tx.onabort = () => reject(tx.error || new Error("写入授权记录被中断"));
    });
  }

  // 剧情导演台的项目目录：与资产目录共用同库同 store，但只写 token 记录，
  // 绝不覆盖 bridge:default（画布资产目录），否则换项目会把画布落盘目录一起改掉。
  async function authorizeProjectDirectory() {
    if (typeof window.showDirectoryPicker !== "function") {
      throw new Error("当前浏览器不支持选择本地目录，请使用最新版 Chrome 或 Edge");
    }
    const handle = await window.showDirectoryPicker({ mode: "readwrite" });
    const token = makeToken(handle);
    const record = { token, name: handle.name || "项目目录", handle, createdAt: Date.now() };
    const db = await openBridgeDb();
    try {
      await putRecords(db, [{ key: token, value: record }]);
    } finally {
      db.close();
    }
    return record;
  }

  // story iframe 请求授权项目目录：顶层完成选择后把 token/name 回传，
  // handle 留在同源 IndexedDB，iframe 自己按 token 取用。取消不报错回 ok:false。
  async function handleStoryDirectoryRequest(requestId, source) {
    let result;
    try {
      const record = await authorizeProjectDirectory();
      result = { ok: true, token: record.token, name: record.name };
    } catch (error) {
      const cancelled = error && (error.name === "AbortError" || error.name === "NotAllowedError");
      result = cancelled
        ? { ok: false, cancelled: true }
        : { ok: false, error: error?.message || String(error) };
    }
    try {
      source.postMessage(
        { source: "manshiguang-story-host", type: "directory-result", requestId, ...result },
        window.location.origin,
      );
    } catch (_) { /* iframe 已卸载 */ }
  }

  // 一级根授权不再走顶层代理（根授权统一在设置页三卡内手势链直弹，见 story-fs.pickRootDirectory），
  // 旧 request-root-directory handler 已随 chip 移除；残留老缓存页发此消息将无响应→iframe 侧超时中文报错。

  refreshBtn.addEventListener("click", () => {
    const workspace = findWorkspace(activeId);
    if (!workspace) return;
    if (workspace.type !== "frame") {
      activate(workspace.id);
      return;
    }
    const entry = frames.get(workspace.id);
    if (!entry) return;
    stageBoot.dataset.ready = "false";
    entry.ready = false;
    entry.iframe.src = buildUrl(workspace, readState().assetTab);
    window.setTimeout(setBootReady, 14000);
  });

  openTabBtn.addEventListener("click", () => {
    const workspace = findWorkspace(activeId);
    if (!workspace) return;
    const url = workspace.type === "frame"
      ? buildUrl(workspace, readState().assetTab)
      : "../canvas/index.html?v=" + VERSION;
    window.open(url, "_blank", "noopener");
  });

  window.addEventListener("message", (event) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data) return;
    // API设置页点「应用到画布」：重载画布 frame，让它重新读取刚写入的配置。
    if (
      data.source === "manshiguang-canvas-settings" &&
      data.type === "apply-to-canvas"
    ) {
      applyCanvasSettings();
      return;
    }
    // 剧情导演台 iframe 请求授权项目目录：顶层选完把 token 回传，不动资产目录。
    if (
      data.source === "manshiguang-story-embed" &&
      data.type === "request-directory"
    ) {
      handleStoryDirectoryRequest(data.requestId, event.source);
      return;
    }
    // 一级根目录授权请求（request-root-directory）已废：根授权走设置页卡内直弹，不再经顶层代理。
    // 剧情导演台点顶栏文本 API 徽标：切到「设置」工作区并定位文本 API 分区。
    if (
      data.source === "manshiguang-story-embed" &&
      data.type === "open-settings"
    ) {
      focusSettingsSection("text-api");
      return;
    }
    // 设置页「返回」：切回进入设置前的工作区（story 等 frame 只隐藏不销毁，状态还在）。
    if (
      data.source === "manshiguang-canvas-settings" &&
      data.type === "settings-back"
    ) {
      if (settingsReturnId) activate(settingsReturnId);
      return;
    }
    // 设置页顶栏刚建好：把当前返回目标推过去（无来源则隐藏按钮）。
    if (
      data.source === "manshiguang-canvas-settings" &&
      data.type === "settings-hello"
    ) {
      pushSettingsBackTarget();
      return;
    }
    if (data.source !== "manshiguang-asset-embed") return;
    if (data.type === "directory-changed") {
      // 设置页根卡换根后发来：chip 已移除，改为转发所有 frame 重读根/重扫。
      notifyDirectoryChanged();
      return;
    }
    // 姿势库里点「插入画布」：把资产交给画布工作区并切过去，
    // 否则消息只停在外壳层，会出现提示成功但画布没反应的假象。
    if (data.type === "asset-select") {
      deliverToCanvas(data.asset);
    }
  });

  // 把「返回」目标推给设置页：有来源显示「返回××」，无来源（直接开设置 tab）隐藏按钮。
  // 设置 frame 冷启动时补丁未加载，消息会丢：settings-hello 上报时再推一次兜底。
  function pushSettingsBackTarget() {
    const entry = frames.get("settings");
    const win = entry && entry.ready && entry.iframe.contentWindow;
    if (!win) return;
    const label = settingsReturnId ? (findWorkspace(settingsReturnId) || {}).label || "" : "";
    try {
      win.postMessage(
        { source: "manshiguang-studio", type: "settings-back-target", label },
        window.location.origin,
      );
    } catch (_) { /* iframe 已卸载 */ }
  }

  // 设置 frame 可能还没建/没就绪：先 activate 建 frame，就绪后再转发，未就绪按 load 重试一次。
  function focusSettingsSection(section) {
    activate("settings");
    const entry = frames.get("settings");
    if (!entry) return;
    const send = () => {
      const win = entry.iframe.contentWindow;
      if (!entry.ready || !win) return false;
      try {
        win.postMessage(
          { source: "manshiguang-studio", type: "focus-section", section },
          window.location.origin,
        );
        return true;
      } catch (_) {
        return false;
      }
    };
    if (send()) return;
    entry.iframe.addEventListener("load", () => window.setTimeout(send, 300), { once: true });
  }

  // 复用 refreshBtn 的重载写法：只重置画布 iframe 的 src，不销毁、不动设置页自身。
  function applyCanvasSettings() {
    const workspace = findWorkspace("canvas");
    const entry = frames.get("canvas");
    // 画布 frame 还没建过：新建的画布首载即读新配置，无需重载。
    if (!workspace || !entry) return;
    stageBoot.dataset.ready = "false";
    entry.ready = false;
    entry.iframe.src = buildUrl(workspace, readState().assetTab);
    window.setTimeout(setBootReady, 14000);
  }

  function showNote(message) {
    if (!stageNote || !stageNoteText) return;
    stageNoteText.textContent = message;
    stageNote.hidden = false;
    window.setTimeout(() => { stageNote.hidden = true; }, 8000);
  }

  function deliverToCanvas(asset) {
    if (!asset) return;
    const entry = frames.get("canvas");
    if (!entry || !entry.ready) {
      activate("canvas");
      window.setTimeout(() => deliverToCanvas(asset), 1200);
      return;
    }
    const host = entry.iframe.contentWindow && entry.iframe.contentWindow.__MS_CANVAS_ASSET_HOST__;
    if (host && typeof host.receiveAsset === "function" && host.receiveAsset(asset)) {
      activate("canvas");
      return;
    }
    // 画布补丁尚未就绪：先切过去，稍后重试一次。
    activate("canvas");
    window.setTimeout(() => {
      const retry = frames.get("canvas");
      const again = retry && retry.iframe.contentWindow && retry.iframe.contentWindow.__MS_CANVAS_ASSET_HOST__;
      if (!again || typeof again.receiveAsset !== "function" || !again.receiveAsset(asset)) {
        showNote("画布还没准备好，请在画布工作区打开一个工作流后再点一次「插入画布」。");
      }
    }, 2500);
  }

  function boot() {
    const hash = (location.hash || "").replace("#", "");
    const saved = readState().workspace;
    const start = findWorkspace(hash) || findWorkspace(saved) || WORKSPACES[0];
    renderRail();
    activate(start.id, { keepHash: !findWorkspace(hash) });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
