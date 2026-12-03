(() => {
  "use strict";

  const VERSION = "20261202-20";
  const BRIDGE_DB = "manshiguang-canvas-bridge";
  const DB_VERSION = 1;
  const STORE = "directoryHandles";
  const DEFAULT_KEY = "bridge:default";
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
      id: "imagelab",
      label: "设定与出图",
      tagline: "人物造型、场景、道具设定图",
      kicker: "LOOK DEVELOPMENT",
      icon: "icon-image",
      type: "soon",
      state: "规划中",
      purpose:
        "管理“可复用的视觉设定”：角色定妆照、三视图/四视图、场景板、道具板、生物设定。每个设定保留状态变体与版本，出图任务从这里取参考，避免每次重画。",
      inputs: [
        "剧情导演台的人物与场景描述",
        "图片工坊里的姿势、服装、人像参考",
        "已有的设定图与版本记录",
      ],
      outputs: [
        "角色设定图（含多视图与状态变体）",
        "场景/道具/生物设定板",
        "可直接复制的生图提示词",
      ],
      relation:
        "与图片工坊分工：工坊是“外部素材参考库”，这里是“你自己的设定资产”。两者互相引用，不重复存储。",
    },
    {
      id: "human",
      label: "数字人视频",
      tagline: "镜头生成、参考生视频",
      kicker: "MOTION STUDIO",
      icon: "icon-human",
      type: "soon",
      state: "规划中",
      purpose:
        "把分镜脚本变成动态镜头：按镜头组织参考图与提示词，提交参考生视频任务，管理每个镜头的版本与取舍，并把通过的镜头交给剪辑。",
      inputs: [
        "剧情导演台的分镜脚本",
        "设定与出图产出的角色/场景图",
        "图片工坊的姿势与构图参考",
      ],
      outputs: [
        "逐镜头视频片段与版本记录",
        "镜头级提示词与参考组合",
        "可交给剪辑的镜头清单",
      ],
      relation:
        "生成任务本身继续在画布里跑（节点工作流），这里负责按镜头组织与验收，不重复实现生成逻辑。",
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
      tagline: "队列、历史、导出",
      kicker: "PIPELINE",
      icon: "icon-task",
      type: "soon",
      state: "规划中",
      purpose:
        "跨工作区的总控：查看正在跑与排队的生成任务，回溯历史产出，按集汇总素材与镜头，导出成片与发布物料。",
      inputs: [
        "各工作区提交的生成任务",
        "画布的历史记录与产物",
        "资产目录里的落盘文件",
      ],
      outputs: [
        "任务队列与状态总览",
        "按集归档的产出清单",
        "成片导出与发布物料",
      ],
      relation:
        "只读汇总为主，不接管生成过程；失败任务给出可定位的原因而不是笼统报错。",
    },
    {
      id: "settings",
      label: "设置",
      tagline: "API设置，后续其它设置统一入口",
      kicker: "SETTINGS",
      icon: "icon-settings",
      type: "frame",
      url: "../canvas/settings.html?v=" + VERSION,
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
    // story 顶栏自带「返回项目列表 + 首页」，重载走 Ctrl+R，与 settings 同口径。
    if (studioBar) studioBar.hidden = workspace.id === "canvas" || workspace.id === "settings" || workspace.id === "story";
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

  async function readDefaultDirectory() {
    const db = await openBridgeDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE, "readonly");
        const request = tx.objectStore(STORE).get(DEFAULT_KEY);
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

  async function refreshDirChip() {
    dirChip.classList.remove("is-ready", "is-error");
    try {
      const record = await readDefaultDirectory();
      if (record?.handle) {
        dirChip.classList.add("is-ready");
        dirLabel.textContent = "资产目录已授权";
        dirHint.textContent = record.name ? "当前：" + record.name : "画布与资产库共用";
      } else {
        dirLabel.textContent = "授权资产目录";
        dirHint.textContent = "点击选择本地目录，供画布落盘与读取素材";
      }
    } catch (error) {
      dirChip.classList.add("is-error");
      dirLabel.textContent = "资产目录状态未知";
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

  // 授权在工作台顶层完成：顶层点击一定是真实用户手势，
  // 再把 handle 写进与画布桥接层同库同键的 IndexedDB，iframe 里的画布直接复用。
  async function authorizeFromShell() {
    if (typeof window.showDirectoryPicker !== "function") {
      throw new Error("当前浏览器不支持选择本地目录，请使用最新版 Chrome 或 Edge");
    }
    const handle = await window.showDirectoryPicker({ mode: "readwrite" });
    const token = makeToken(handle);
    const record = { token, name: handle.name || "浏览器素材目录", handle, createdAt: Date.now() };
    const db = await openBridgeDb();
    try {
      await putRecords(db, [
        { key: token, value: record },
        { key: DEFAULT_KEY, value: record },
      ]);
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

  async function requestDirectory() {
    try {
      dirChip.classList.remove("is-error");
      dirLabel.textContent = "等待选择目录…";
      dirHint.textContent = "在系统窗口中选择资产目录";
      const record = await authorizeFromShell();
      dirChip.classList.add("is-ready");
      dirLabel.textContent = "资产目录已授权";
      dirHint.textContent = "当前：" + (record.name || "已授权目录");
      // 通知已加载的画布：授权变了，素材路径缓存需要重新确认。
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
