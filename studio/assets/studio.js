(() => {
  "use strict";

  const VERSION = "20261212-6";
  const BRIDGE_DB = "manshiguang-canvas-bridge";
  const DB_VERSION = 1;
  const STORE = "directoryHandles";
  const DEFAULT_KEY = "bridge:default";
  const ROOT_KEY = "bridge:root"; // 左下角「工作台根目录」chip 管这条；画布卡管 bridge:default，两条独立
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
      label: "图片工坊",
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
      label: "看背影识人",
      tagline: "背影片段限时辨认小游戏",
      kicker: "BACK VIEW QUIZ",
      icon: "icon-trophy",
      type: "frame",
      url: "../game/index.html?v=" + VERSION + "&host=studio",
      state: "在线",
    },
    {
      id: "tasks",
      label: "任务与成片",
      tagline: "汇总、队列、清单",
      kicker: "PIPELINE",
      icon: "icon-task",
      type: "frame",
      url: "../tasks/index.html?v=" + VERSION + "&host=studio",
      state: "在线",
    },
    {
      id: "settings",
      label: "设置",
      tagline: "API设置，后续其它设置统一入口",
      kicker: "SETTINGS",
      icon: "icon-settings",
      type: "frame",
      // host=settings：让设置页 iframe 内的根目录授权走顶层窗口代理（目录授权硬边界，iframe 直连弹不出）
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
    // 画布/设置/剧情导演台自带整页标题栏，外壳这一行是重复信息：整行收起，
    // 舞台区用 flex:1 自动占满，其它 tab（图片工坊/占位区）保持原样。
    // story/数字人 顶栏自带「返回 + 首页」，重载走 Ctrl+R，与 settings 同口径。
    if (studioBar) studioBar.hidden = ["canvas", "settings", "story", "tasks", "human"].includes(workspace.id);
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
    iframe.setAttribute("allow", "clipboard-write");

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
    link.textContent = workspace.id === "assets" ? "画布" : "画布与图片工坊";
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

  /* ===== 资产目录状态：读取与画布共享的 IndexedDB ===== */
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

  async function readRootDirectory() {
    const db = await openBridgeDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readonly");
        const request = tx.objectStore(STORE).get(ROOT_KEY);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error || new Error("读取授权记录失败"));
      });
    } finally {
      db.close();
    }
  }

  const dirChip = document.getElementById("assetDirChip");
  const dirLabel = document.getElementById("assetDirLabel");
  const dirHint = document.getElementById("assetDirHint");
  // 上次读到的根句柄：给 chip 弹框当 startIn（默认开在当前根，而不是 Chrome 记忆的
  // 「上次选过的任意文件夹」）。只在 refreshDirChip（boot/focus，非点击链路）里赋值，
  // 点击处理同步取用——picker 前零 await，不违反用户手势激活规则。
  let rootHandleCache = null;

  async function refreshDirChip() {
    dirChip.classList.remove("is-ready", "is-error");
    try {
      const record = await readRootDirectory();
      rootHandleCache = record?.handle || null;
      if (record?.handle) {
        dirChip.classList.add("is-ready");
        dirLabel.textContent = "工作台根目录已授权";
        dirHint.textContent = record.name ? "当前：" + record.name : "项目落其下「导演台/」";
      } else {
        dirLabel.textContent = "授权工作台根目录";
        dirHint.textContent = "点击选择一级根目录（导演台项目在其下「导演台/」建文件夹）";
      }
    } catch (error) {
      dirChip.classList.add("is-error");
      dirLabel.textContent = "工作台根目录状态未知";
      dirHint.textContent = error.message || "无法读取授权记录";
    }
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

  // 授权在工作台顶层完成：顶层点击一定是真实用户手势。
  // chip 管「一级根」（bridge:root，导演台/数字人共用）——与画布卡（bridge:default）
  // 两条记录彻底分开，互不覆盖。
  async function authorizeRootFromShell() {
    if (typeof window.showDirectoryPicker !== "function") {
      throw new Error("当前浏览器不支持选择本地目录，请使用最新版 Chrome 或 Edge");
    }
    // startIn＝上次根句柄（rootHandleCache 在非点击链路里备好，这里同步取用零 await）：
    // 换根时对话框开在当前根附近，而不是 Chrome 记忆的「上次任意选择」（如画布 images）。
    const opts = { mode: "readwrite" };
    if (rootHandleCache) opts.startIn = rootHandleCache;
    const handle = await window.showDirectoryPicker(opts);
    rootHandleCache = handle;
    const record = { token: ROOT_KEY, name: handle.name || "工作台根目录", handle, createdAt: Date.now() };
    const db = await openBridgeDb();
    try {
      await putRecords(db, [{ key: ROOT_KEY, value: record }]);
    } finally {
      db.close();
    }
    return record;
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

  // 一级根目录授权：导演台（bridge:root）/数字人（bridge:motion）各自一条，互不影响，
  // 都绝不覆盖 bridge:default（画布资产目录）——与项目授权同守则。
  async function handleStoryRootDirectoryRequest(requestId, source, domain) {
    const key = domain === "motion" ? "bridge:motion" : "bridge:root";
    let result;
    try {
      if (typeof window.showDirectoryPicker !== "function") {
        throw new Error("当前浏览器不支持选择本地目录，请使用最新版 Chrome 或 Edge");
      }
      const handle = await window.showDirectoryPicker({ mode: "readwrite" });
      const record = { token: key, name: handle.name || "根目录", handle, createdAt: Date.now() };
      const db = await openBridgeDb();
      try {
        await putRecords(db, [{ key, value: record }]);
      } finally {
        db.close();
      }
      result = { ok: true, name: record.name };
      // 根变了：刷新左下角 chip（导演台根）+ 通知所有 frame 重读注册表/重扫。
      if (domain !== "motion") { dirChip.classList.add("is-ready"); dirLabel.textContent = "工作台根目录已授权"; dirHint.textContent = "当前：" + (record.name || "已授权目录"); }
      notifyDirectoryChanged();
    } catch (error) {
      const cancelled = error && (error.name === "AbortError" || error.name === "NotAllowedError");
      result = cancelled
        ? { ok: false, cancelled: true }
        : { ok: false, error: error?.message || String(error) };
    }
    try {
      source.postMessage(
        { source: "manshiguang-story-host", type: "root-directory-result", requestId, ...result },
        window.location.origin,
      );
    } catch (_) { /* iframe 已卸载 */ }
  }

  async function requestDirectory() {
    try {
      dirChip.classList.remove("is-error");
      dirLabel.textContent = "等待选择目录…";
      dirHint.textContent = "在系统窗口中选择工作台根目录（如 漫时光）";
      const record = await authorizeRootFromShell();
      dirChip.classList.add("is-ready");
      dirLabel.textContent = "工作台根目录已授权";
      dirHint.textContent = "当前：" + (record.name || "已授权目录");
      // 根变了＝导演台项目路径变，通知 frame 重读注册表/重扫。
      notifyDirectoryChanged();
    } catch (error) {
      if (error && (error.name === "AbortError" || error.name === "NotAllowedError")) {
        await refreshDirChip();
        dirHint.textContent = "已取消选择，未改动当前授权";
        return;
      }
      dirChip.classList.add("is-error");
      dirLabel.textContent = "授权失败";
      dirHint.textContent = error?.message || String(error);
    }
  }

  dirChip.addEventListener("click", requestDirectory);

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
    // 一级根目录授权请求（导演台 bridge:root / 数字人 bridge:motion，按 domain 分流）。
    if (
      data.source === "manshiguang-story-embed" &&
      data.type === "request-root-directory"
    ) {
      handleStoryRootDirectoryRequest(data.requestId, event.source, data.domain);
      return;
    }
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
      refreshDirChip();
      return;
    }
    // 图片工坊里点「插入画布」：把资产交给画布工作区并切过去，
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

  window.addEventListener("focus", refreshDirChip);

  function boot() {
    const hash = (location.hash || "").replace("#", "");
    const saved = readState().workspace;
    const start = findWorkspace(hash) || findWorkspace(saved) || WORKSPACES[0];
    renderRail();
    activate(start.id, { keepHash: !findWorkspace(hash) });
    refreshDirChip();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
