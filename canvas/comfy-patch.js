(() => {
  "use strict";

  // ComfyUI 设置：作为「模型与接口设置」里的独立侧栏 tab，插在「图片API来源设置」之后。
  // 不修改压缩 bundle；React 切换 tab 会重渲染 body，所以这里用 Observer 持续校正挂载状态。
  // v3 起：可添加多台云端、勾选进「自动任务池」（并行）；选机/解析口径统一在 comfy-pool.js。
  const COMFY_KEY = "manshiguang:canvas-comfyui";
  const POOL = () => window.__MS_COMFY_POOL__ || null; // 加载顺序保证先于本文件；取不到退本文件本地实现
  // 「存后删除原文件」开关：web-bridge.js 落盘后读同一个键决定是否调 /__comfy_cleanup/。
  const TAKEOVER_KEY = "manshiguang:canvas-comfy-takeover";
  const readTakeoverPref = () => { try { return window.localStorage.getItem(TAKEOVER_KEY) !== "0"; } catch (_) { return true; } };
  const writeTakeoverPref = (on) => { try { window.localStorage.setItem(TAKEOVER_KEY, on ? "1" : "0"); } catch (_) {} };
  const STYLE_ID = "ms-comfy-style";
  const TAB_ID = "ms-comfy-tab-btn";
  const SECTION_ID = "ms-comfy-section";
  const VIEW_CLASS = "ms-comfy-view";
  const PROXY_PREFIX = "/__comfy/";
  const LOCAL_ID = "local";
  const CLOUD_ID = "cloud";

  // 内置两卡恒在、不可删；动态云端卡 id = cloud-<随机>，可删。图标/占位/提示按 kind 给。
  const PROFILE_META = {
    local: { icon: "🖥️", badge: "本机", placeholder: "http://127.0.0.1:8188", hint: "默认指向本机 8188 端口。地址变化后会自动重新检测。", hasKey: false },
    cloud: { icon: "☁️", badge: "云端", placeholder: "https://your-comfyui-host.example", hint: "云端请使用 https 地址；服务需要鉴权时可填写访问密钥。", hasKey: true },
  };
  const metaFor = (profile) => PROFILE_META[(profile && profile.kind) || "cloud"] || PROFILE_META.cloud;


  let comfyState = null;
  let comfyActive = false;
  let modalWasOpen = false;
  let tabButton = null;
  let section = null;
  let syncQueued = false;
  const runtime = { status: new Map(), timers: new Map(), workflows: new Map(), details: new Map() };

  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // 写入前用「浏览器规范化后的 HTML」比较，避免属性序列化差异（属性顺序、多余空格、
  // 布尔属性写法等）被误判为「内容变了」，从而把同一份标记反复重写。
  // 反复重写会让按钮在 mousedown 与 mouseup 之间被销毁替换，用户表现为「点不动」。
  function setHtmlIfChanged(el, html) {
    if (!el) return false;
    if (el.innerHTML === html) return false;
    const probe = document.createElement("template");
    probe.innerHTML = html;
    if (el.innerHTML === probe.innerHTML) return false;
    el.innerHTML = html;
    return true;
  }

  // 解析/校验全部委托 comfy-pool.js（唯一口径）；POOL 缺席（漏挂脚本）才退本文件旧算法，
  // 退化结果只影响本页、且形状对齐 v3（poolIds 缺省=[activeId]），不把配置写坏。
  function normalizeComfyUrl(raw) { return POOL() ? POOL().normalizeComfyUrl(raw) : localNormalizeUrl(raw); }
  function comfyUrlError(raw) { return POOL() ? POOL().comfyUrlError(raw) : localUrlError(raw); }

  function localNormalizeUrl(raw) {
    const text = String(raw || "").trim();
    if (!text) return "";
    const withScheme = /^https?:\/\//i.test(text) ? text : `http://${text}`;
    try {
      const url = new URL(withScheme);
      return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
    } catch { return withScheme.replace(/\/+$/, ""); }
  }

  function localUrlError(raw) {
    const text = String(raw || "").trim();
    if (!text) return "请先填写 ComfyUI 服务地址。";
    let url;
    try { url = new URL(localNormalizeUrl(text)); } catch { return "地址格式无法识别，请填写完整 URL。"; }
    if (url.protocol === "https:") return "";
    if (url.protocol !== "http:") return "只支持 http 或 https 地址。";
    const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
    if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) return "本机 http 地址只允许 127.0.0.1 / localhost；远程服务请使用 https。";
    return "";
  }

  function localNormalizeSelected(value) {
    if (!value || typeof value !== "object" || typeof value.path !== "string" || !value.path) return null;
    const parts = value.path.split("/").filter(Boolean);
    return {
      path: value.path,
      name: typeof value.name === "string" && value.name.trim() ? value.name.trim() : (parts[parts.length - 1] || value.path),
      size: Number.isFinite(value.size) ? value.size : 0,
      modified: Number.isFinite(value.modified) ? value.modified : 0,
      nodeCount: Number.isFinite(value.nodeCount) ? value.nodeCount : 0,
      fetchedAt: Number.isFinite(value.fetchedAt) ? value.fetchedAt : 0,
      baseUrl: typeof value.baseUrl === "string" ? value.baseUrl : "",
      enabled: value.enabled !== false,
    };
  }

  function readComfyState() {
    if (POOL()) return POOL().readComfyState();
    // 退化路径：读 v2/v3 原样、补齐形状（只本页可见，不落盘除非用户改动）
    let stored = null;
    try { const raw = window.localStorage.getItem(COMFY_KEY); stored = raw ? JSON.parse(raw) : null; } catch { stored = null; }
    const profiles = (Array.isArray(stored?.profiles) && stored.profiles.length ? stored.profiles : [{ id: LOCAL_ID }, { id: CLOUD_ID }]).map(saved => ({
      id: saved.id,
      kind: saved.kind || (saved.id === LOCAL_ID ? "local" : "cloud"),
      name: typeof saved.name === "string" && saved.name.trim() ? saved.name.trim() : (saved.id === LOCAL_ID ? "本地 ComfyUI" : "云端 ComfyUI"),
      baseUrl: typeof saved.baseUrl === "string" ? saved.baseUrl : (saved.id === LOCAL_ID ? "http://127.0.0.1:8188" : ""),
      apiKey: typeof saved.apiKey === "string" ? saved.apiKey : "",
      selectedWorkflows: (Array.isArray(saved.selectedWorkflows) ? saved.selectedWorkflows : (saved.selectedWorkflow ? [saved.selectedWorkflow] : [])).map(localNormalizeSelected).filter(Boolean),
    }));
    const activeId = profiles.some(p => p.id === stored?.activeId) ? stored.activeId : "";
    const poolIds = Array.isArray(stored?.poolIds) ? stored.poolIds.filter(id => profiles.some(p => p.id === id)) : (activeId ? [activeId] : []);
    return { version: 3, activeId, poolIds, profiles };
  }

  // 单选兼容：旧代码读 profile.selectedWorkflow 时取第一项
  function selectedWorkflowsOf(profile) {
    const list = Array.isArray(profile?.selectedWorkflows) ? profile.selectedWorkflows : [];
    // 不按 baseUrl 过滤：勾选本就挂在单个 profile 上，改地址（补斜杠/127↔localhost/重填）
    // 会让历史条目全部失配，「勾了变没勾」且落盘不可逆。跨服务串台由 profile 本身隔离。
    return list.filter(item => item && item.path);
  }

  function isWorkflowSelected(profile, path) {
    return selectedWorkflowsOf(profile).some(item => item.path === path);
  }

  function toggleSelectedWorkflow(profile, item, url) {
    const list = Array.isArray(profile.selectedWorkflows) ? profile.selectedWorkflows : [];
    const index = list.findIndex(entry => entry.path === item.path);
    if (index >= 0) list.splice(index, 1);
    else list.push({
      path: item.path,
      name: item.name,
      size: item.size,
      modified: item.modified,
      nodeCount: Number.isFinite(item.nodeCount) ? item.nodeCount : 0,
      fetchedAt: Date.now(),
      baseUrl: url,
      // 勾选≠启用：新勾的默认未启用（显式写 false），点「启用」才进各页下拉
      enabled: false,
    });
    profile.selectedWorkflows = list;
    return index < 0;
  }

  // 已勾选条目的「启用/禁用」：只翻 enabled，记录留着（重新启用免再勾选+校验）。
  // 消费方（画布节点下拉、story 出图出片、__MS_COMFY__）一律过滤未启用项。
  function toggleWorkflowEnabled(profile, path) {
    const entry = (profile.selectedWorkflows || []).find(one => one.path === path);
    if (!entry) return;
    entry.enabled = entry.enabled === false;
    saveComfyState();
  }

  function saveComfyState() {
    if (!comfyState) return;
    if (POOL()) { POOL().writeComfyState(comfyState); return; }
    try { window.localStorage.setItem(COMFY_KEY, JSON.stringify(comfyState)); } catch {}
    publishActiveComfy();
  }

  function profileMeta(id) { return metaFor(comfyProfile(id) || { id }); }
  function comfyProfile(id) { return comfyState?.profiles.find(p => p.id === id) || null; }
  function activeComfyProfile() { return comfyState?.activeId ? comfyProfile(comfyState.activeId) : null; }
  function inPool(id) { return Array.isArray(comfyState?.poolIds) && comfyState.poolIds.includes(id); }
  function profileStillAt(id, url) {
    const current = comfyProfile(id);
    return Boolean(current && normalizeComfyUrl(current.baseUrl) === url);
  }

  function publishActiveComfy() {
    if (POOL()) { POOL().publish(); return; }
    const active = activeComfyProfile();
    const baseUrl = active ? normalizeComfyUrl(active.baseUrl) : "";
    const selectedWorkflows = active ? selectedWorkflowsOf(active).filter(item => item.enabled !== false).map(item => ({ ...item })) : [];
    window.__MS_COMFY__ = {
      activeId: active?.id || "",
      baseUrl,
      apiKey: active?.apiKey || "",
      selectedWorkflows,
      // 兼容旧消费者：仍暴露第一项
      selectedWorkflow: selectedWorkflows[0] || null,
      updatedAt: Date.now(),
    };
    window.dispatchEvent(new CustomEvent("manshiguang:comfy-changed", { detail: window.__MS_COMFY__ }));
  }

  function workflowKey(profile) {
    return normalizeComfyUrl(profile?.baseUrl);
  }

  function workflowName(path) {
    const parts = String(path || "").split("/").filter(Boolean);
    return parts[parts.length - 1] || String(path || "");
  }

  function formatBytes(size) {
    const value = Number(size);
    if (!Number.isFinite(value) || value <= 0) return "大小未知";
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  }

  function formatWorkflowTime(modified) {
    const raw = Number(modified);
    if (!Number.isFinite(raw) || raw <= 0) return "时间未知";
    const value = raw < 1e12 ? raw * 1000 : raw;
    try {
      return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
    } catch { return "时间未知"; }
  }

  function workflowHeaders(profile) {
    const headers = {};
    if (profile?.apiKey?.trim()) headers["X-MS-Comfy-Key"] = profile.apiKey.trim();
    return headers;
  }

  function workflowCache(profile, create = false) {
    const key = workflowKey(profile);
    if (!key) return null;
    let cache = runtime.workflows.get(key);
    if (!cache && create) {
      cache = { items: [], search: "", loading: false, error: "", notice: null, loadedAt: 0, detailLoading: "" };
      runtime.workflows.set(key, cache);
    }
    return cache || null;
  }

  function setStatus(id, kind, text) {
    runtime.status.set(id, { kind, text: text || "" });
    applyStatusToDom(id);
  }

  function statusClass(kind) {
    if (kind === "ok") return "is-ok";
    if (kind === "error") return "is-error";
    if (kind === "testing") return "is-muted";
    return "";
  }

  function applyStatusToDom(id) {
    const card = document.querySelector(`#${SECTION_ID} [data-comfy-id="${CSS.escape(id)}"]`);
    if (!card) return;
    const status = runtime.status.get(id) || { kind: "idle", text: "" };
    const result = card.querySelector(".ms-comfy__result");
    if (result) {
      if (result.textContent !== status.text) result.textContent = status.text;
      const nextClass = `ms-comfy__result ${statusClass(status.kind)}`.trim();
      if (result.className !== nextClass) result.className = nextClass;
      result.hidden = !status.text;
    }
    const testBtn = card.querySelector('[data-ms-comfy-action="test"]');
    if (testBtn) {
      const testing = status.kind === "testing";
      const nextLabel = testing ? "检测中…" : "测试连接";
      testBtn.disabled = testing;
      // 同值赋 textContent 也会产生 childList 记录 → 配合本文件 MutationObserver 成永动循环，比较后再写。
      if (testBtn.textContent !== nextLabel) testBtn.textContent = nextLabel;
    }
  }

  function installStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .settings-modal__body.ms-comfy-view > *:not(#${SECTION_ID}) { display: none !important; }
      #${SECTION_ID} { display: none; }
      .settings-modal__body.ms-comfy-view > #${SECTION_ID} { display: flex !important; }
      .ms-comfy__body { display: flex; flex-direction: column; gap: 16px; }
      .ms-comfy__note { margin: 0; padding: 10px 12px; border: 1px solid #e4dcd4; border-radius: 12px; background: #faf7f4; color: #6d5e52; font-size: 12px; line-height: 1.7; }
      .ms-comfy__list { display: flex; flex-direction: column; gap: 16px; }
      .ms-comfy__hint { grid-column: 1 / -1; margin: 0; color: #8b7c6f; font-size: 12px; line-height: 1.6; }
      .ms-comfy__inactive { grid-column: 1 / -1; margin: 0; padding: 8px 10px; border: 1px dashed #d8c9bb; border-radius: 10px; color: #8b7c6f; font-size: 12px; line-height: 1.6; }
      .ms-comfy__result { grid-column: 1 / -1; margin: 0; font-size: 12px; line-height: 1.6; color: #6d5e52; word-break: break-all; }
      .ms-comfy__result.is-ok { color: #1a7f4b; }
      .ms-comfy__result.is-error { color: #b42318; }
      .ms-comfy__result.is-muted { color: #8b7c6f; }
      .ms-comfy__footnote { margin: 0; color: #8b7c6f; font-size: 12px; line-height: 1.7; }
      #${TAB_ID} .ms-comfy-tab-icon { display: inline-flex; align-items: center; justify-content: center; width: 16px; font-size: 13px; }
      .ms-comfy__workflows { grid-column: 1 / -1; display: flex; flex-direction: column; gap: 10px; padding-top: 14px; border-top: 1px solid #8f7c681f; }
      .ms-comfy__workflows-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
      .ms-comfy__workflows-heading { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; min-width: 0; }
      .ms-comfy__workflows-title { color: #4b3d33; font-size: 13px; font-weight: 700; }
      .ms-comfy__workflows-count { color: #8d7868; font-size: 11px; }
      .ms-comfy__workflows-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .ms-comfy__workflows-button { height: 28px; padding: 0 12px; border: 1px solid #d8c9bb; border-radius: 999px; background: #fff; color: #6d5e52; font-size: 11px; font-weight: 700; cursor: pointer; }
      .ms-comfy__workflows-button:hover:not(:disabled) { border-color: #ff6a1a; color: #d9530d; }
      .ms-comfy__workflows-button--primary { border-color: #ff6a1a; background: #fff4ec; color: #d9530d; }
      .ms-comfy__workflows-button:disabled { cursor: not-allowed; opacity: .52; }
      .ms-comfy__workflow-search { width: 100%; box-sizing: border-box; }
      .ms-comfy__workflow-message { margin: 0; padding: 9px 11px; border-radius: 10px; background: #8f7c680d; color: #8d7868; font-size: 11px; line-height: 1.65; }
      .ms-comfy__workflow-message[hidden] { display: none !important; }
      .ms-comfy__workflow-message.is-error { background: #fff1ee; color: #b42318; }
      .ms-comfy__workflow-message.is-ok { background: #e9f7ef; color: #217a50; }
      .ms-comfy__workflows-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; max-height: 236px; overflow: auto; overflow-anchor: none; padding: 2px; }
      .ms-comfy__workflow { display: flex; min-width: 0; align-items: center; gap: 8px; padding: 8px 10px; border: 1px solid #8f7c681f; border-radius: 10px; background: #ffffffa6; color: #3a2f27; cursor: pointer; }
      .ms-comfy__workflow:hover { border-color: #ff6a1a59; background: #fffaf6; }
      .ms-comfy__workflow.is-selected { border-color: #ff6a1a80; background: #fff5ee; }
      .ms-comfy__workflow.is-busy { opacity: 0.65; pointer-events: none; }
      .ms-comfy__workflow-check { flex: 0 0 auto; width: 14px; height: 14px; margin: 0; accent-color: #ff6a1a; cursor: pointer; }
      .ms-comfy__workflow-body { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1; }
      .ms-comfy__workflow-name { min-width: 0; overflow: hidden; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
      .ms-comfy__workflow-meta { color: #8d7868; font-size: 10px; line-height: 1.5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ms-comfy__workflow-tag { margin-left: auto; padding: 2px 6px; border-radius: 999px; background: #8f7c6814; color: #8d7868; font-size: 9px; line-height: 1.4; flex: 0 0 auto; }
      .ms-comfy__workflow-tag.is-selected { background: #ff6a1a1a; color: #d9530d; }
      .ms-comfy__workflow-tag.is-off { background: #8f7c681f; color: #8d7868; }
      .ms-comfy__workflow-toggle { flex: 0 0 auto; padding: 2px 8px; border: 1px solid #8f7c6833; border-radius: 999px; background: #fff; color: #6b5b4d; font-size: 10px; cursor: pointer; }
      .ms-comfy__workflow-toggle:hover { border-color: #ff6a1a80; color: #d9530d; }
      .ms-comfy__workflow.is-off { opacity: 0.6; }
      .ms-comfy__workflow.is-off .ms-comfy__workflow-name { text-decoration: line-through; text-decoration-color: #8f7c6866; }
      .ms-comfy__workflow-empty { grid-column: 1 / -1; padding: 9px 11px; border-radius: 10px; background: #8f7c680d; color: #8d7868; font-size: 11px; line-height: 1.65; }
      .ms-comfy__pool-row { grid-column: 1 / -1; display: flex; align-items: baseline; gap: 8px; padding: 8px 10px; border: 1px solid #8f7c681f; border-radius: 10px; background: #ffffffa6; cursor: pointer; }
      .ms-comfy__pool-row input[type="checkbox"] { flex: 0 0 auto; width: 14px; height: 14px; accent-color: #ff6a1a; cursor: pointer; }
      .ms-comfy__pool-row span { color: #4b3d33; font-size: 12px; font-weight: 700; }
      .ms-comfy__pool-row em { color: #8d7868; font-size: 11px; font-style: normal; }
      .ms-comfy__pool-badge { padding: 2px 8px; border-radius: 999px; background: #ff6a1a1a; color: #d9530d; font-size: 10px; font-weight: 700; }
      .ms-comfy__pool-bar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 12px 14px; border: 1px dashed #d8c9bb; border-radius: 12px; }
      .ms-comfy__pool-bar .ms-comfy__footnote { margin: 0; }
      .ms-api-card__button--danger:hover:not(:disabled) { border-color: #b42318; color: #b42318; }
    `;
    document.head.appendChild(style);
  }

  function workflowPanelParts(profile) {
    const url = normalizeComfyUrl(profile.baseUrl);
    const cache = workflowCache(profile);
    const items = Array.isArray(cache?.items) ? cache.items : [];
    const query = String(cache?.search || "").trim().toLowerCase();
    const filtered = items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => !query || `${item.name} ${item.path}`.toLowerCase().includes(query));
    const selectedList = selectedWorkflowsOf(profile);
    const selectedMap = new Map(selectedList.map(item => [item.path, item]));

    let message = "";
    let messageKind = "";
    if (cache?.error) {
      message = cache.error;
      messageKind = "error";
    } else if (cache?.loading) {
      message = "正在读取 ComfyUI 工作流列表…";
      messageKind = "muted";
    } else if (cache?.detailLoading) {
      message = `正在读取并校验「${workflowName(cache.detailLoading)}」…`;
      messageKind = "muted";
    } else if (cache?.notice?.text) {
      message = cache.notice.text;
      messageKind = cache.notice.kind || "";
    } else if (!cache?.loadedAt) {
      message = "点击刷新读取本机 ComfyUI 的工作流列表。";
      messageKind = "muted";
    } else if (!items.length) {
      message = "这个 ComfyUI 的 workflows 目录里还没有保存的工作流。";
      messageKind = "muted";
    } else if (!filtered.length) {
      message = "没有匹配的工作流，换个关键词试试。";
      messageKind = "muted";
    }

    const count = cache?.loading ? "读取中…" : (cache?.loadedAt ? `共 ${items.length} 个` : "");
    let loadedAt = "";
    if (cache?.loadedAt) {
      try { loadedAt = `最近拉取 ${new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" }).format(new Date(cache.loadedAt))}`; } catch { loadedAt = ""; }
    }
    // 行模板与勾选/启用/校验状态无关（签名相同就不重写），状态全由 syncWorkflowChecks 增量写；
    // 异步校验期间的重写会摘掉整表节点，用户 mousedown/mouseup 跨重写时 click 落在脱离节点上被吞。
    const listHtml = filtered.length ? filtered.map(({ item, index }) => `
        <label class="ms-comfy__workflow" data-ms-comfy-workflow-index="${index}" title="${escapeHtml(item.path)}">
          <input type="checkbox" class="ms-comfy__workflow-check" data-ms-comfy-workflow-check="${index}" />
          <span class="ms-comfy__workflow-body">
            <span class="ms-comfy__workflow-name">${escapeHtml(item.name)}</span>
            <span class="ms-comfy__workflow-meta">${formatBytes(item.size)} · ${formatWorkflowTime(item.modified)}<span data-ms-comfy-workflow-nodes hidden></span></span>
          </span>
          <button type="button" class="ms-comfy__workflow-toggle" data-ms-comfy-workflow-toggle="${index}" hidden>禁用</button>
          <span class="ms-comfy__workflow-tag">选用</span>
        </label>`).join("") : `<div class="ms-comfy__workflow-empty">${cache?.loading ? "正在读取…" : "暂无可选工作流"}</div>`;
    const signature = filtered.length ? filtered.map(({ item, index }) => `${index}:${item.path}:${item.size}:${item.modified}`).join("|") : `#${cache?.loading ? "l" : "e"}`;

    return {
      count,
      loadedAt,
      message,
      messageClass: `ms-comfy__workflow-message${messageKind ? ` is-${messageKind}` : ""}`,
      listHtml,
      signature,
    };
  }

  function workflowPanelMarkup(profile) {
    return `
      <div class="ms-comfy__workflows" data-ms-comfy-workflows>
        <div class="ms-comfy__workflows-head">
          <div class="ms-comfy__workflows-heading">
            <span class="ms-comfy__workflows-title">工作流列表</span>
            <span class="ms-comfy__workflows-count" data-ms-comfy-workflow-count></span>
            <span class="ms-comfy__workflows-count" data-ms-comfy-workflow-time></span>
          </div>
          <div class="ms-comfy__workflows-actions">
            <button type="button" class="ms-comfy__workflows-button ms-comfy__workflows-button--primary" data-ms-comfy-action="refresh-workflows">刷新列表</button>
            <button type="button" class="ms-comfy__workflows-button ms-comfy__workflows-button--primary" data-ms-comfy-action="enable-checked-workflows" title="把所有已勾选但未启用的工作流一次性启用，进入画布节点/数字人/工坊下拉">启用所勾选</button>
            <button type="button" class="ms-comfy__workflows-button" data-ms-comfy-action="select-all-workflows">全选</button>
            <button type="button" class="ms-comfy__workflows-button" data-ms-comfy-action="clear-workflow">清空</button>
          </div>
        </div>
        <input class="ms-api-card__input ms-comfy__workflow-search" data-ms-comfy-workflow-search type="search" autocomplete="off" placeholder="搜索工作流名称或路径" />
        <div data-ms-comfy-workflow-message hidden></div>
        <div class="ms-comfy__workflows-list" data-ms-comfy-workflow-list></div>
        <p class="ms-comfy__footnote">可勾选多个工作流；勾选只是登记，点行上「启用」或顶部「启用所勾选」后才进画布节点/数字人/工坊下拉。</p>
      </div>`;
  }

  function renderWorkflowPanel(profile) {
    const card = document.querySelector(`#${SECTION_ID} [data-comfy-id="${CSS.escape(profile.id)}"]`);
    const block = card?.querySelector("[data-ms-comfy-workflows]");
    if (!block) return;
    const parts = workflowPanelParts(profile);
    const count = block.querySelector("[data-ms-comfy-workflow-count]");
    const time = block.querySelector("[data-ms-comfy-workflow-time]");
    const message = block.querySelector("[data-ms-comfy-workflow-message]");
    const list = block.querySelector("[data-ms-comfy-workflow-list]");
    const search = block.querySelector("[data-ms-comfy-workflow-search]");
    if (count && count.textContent !== parts.count) count.textContent = parts.count;
    if (time && time.textContent !== parts.loadedAt) time.textContent = parts.loadedAt;
    // 与文本/视频/语音 API 分区一致：无「已勾选未启用」项时「启用所勾选」置灰（点了是空转）。
    // 增量写属性、不碰按钮节点，无 61c0584 那种吞点击顾虑。
    const enableBtn = block.querySelector('[data-ms-comfy-action="enable-checked-workflows"]');
    if (enableBtn) {
      const hasPending = selectedWorkflowsOf(profile).some(item => item.enabled === false);
      if (enableBtn.disabled === hasPending) enableBtn.disabled = !hasPending;
    }
    if (search && document.activeElement !== search) {
      const nextSearch = workflowCache(profile)?.search || "";
      if (search.value !== nextSearch) search.value = nextSearch;
    }
    if (message) {
      if (message.textContent !== parts.message) message.textContent = parts.message;
      if (message.className !== parts.messageClass) message.className = parts.messageClass;
      if (message.hidden === Boolean(parts.message)) message.hidden = !parts.message;
    }
    // 行 DOM 只在列表内容（签名）变化时重写；勾选/启用/校验态一律增量写，节点恒不销毁——
    // 重写会让用户 mousedown→mouseup 之间踩到脱离节点，click 被吞（表现为「勾了一个就点不动第二个」）。
    if (list) {
      if (list.__msComfySig !== parts.signature) {
        setHtmlIfChanged(list, parts.listHtml);
        list.__msComfySig = parts.signature;
      }
      syncWorkflowChecks(list, profile);
    }
  }

  function syncWorkflowChecks(list, profile) {
    if (!list) return;
    const cache = workflowCache(profile);
    const selectedMap = new Map(selectedWorkflowsOf(profile).map(item => [item.path, item]));
    list.querySelectorAll("[data-ms-comfy-workflow-check]").forEach(input => {
      const item = cache?.items?.[Number(input.dataset.msComfyWorkflowCheck)];
      const picked = item && selectedMap.get(item.path);
      const checked = Boolean(picked);
      const off = checked && picked.enabled === false;
      const busy = cache?.detailLoading === item?.path;
      if (input.checked !== checked) input.checked = checked;
      if (input.disabled !== busy) input.disabled = busy;
      const row = input.closest(".ms-comfy__workflow");
      row?.classList.toggle("is-selected", checked);
      row?.classList.toggle("is-off", off);
      row?.classList.toggle("is-busy", busy);
      const busyAttr = row?.getAttribute("aria-busy") === "true";
      if (busyAttr !== busy) (busy ? row.setAttribute("aria-busy", "true") : row.removeAttribute("aria-busy"));
      // 同值写 textContent 也产生 childList 记录，比较后再写（防 MutationObserver→queueSync 永动）
      const nodes = row?.querySelector("[data-ms-comfy-workflow-nodes]");
      const nodeText = checked && picked?.nodeCount ? ` · ${picked.nodeCount} 个节点` : "";
      if (nodes && nodes.textContent !== nodeText) nodes.textContent = nodeText;
      if (nodes && nodes.hidden === Boolean(nodeText)) nodes.hidden = !nodeText;
      const tag = row?.querySelector(".ms-comfy__workflow-tag");
      tag?.classList.toggle("is-selected", checked && !off);
      tag?.classList.toggle("is-off", off);
      if (tag) {
        const nextTag = busy ? "读取中" : checked ? (off ? "已勾选" : "已启用") : "选用";
        if (tag.textContent !== nextTag) tag.textContent = nextTag;
      }
      const toggle = row?.querySelector(".ms-comfy__workflow-toggle");
      if (toggle) {
        if (toggle.hidden === checked) toggle.hidden = !checked;
        const nextBtn = off ? "启用" : "禁用";
        if (toggle.textContent !== nextBtn) toggle.textContent = nextBtn;
        const nextTitle = off ? "启用：进画布节点/数字人/工坊下拉" : "停用：保留勾选记录，但不进任何下拉（免重新校验）";
        if (toggle.title !== nextTitle) toggle.title = nextTitle;
      }
    });
  }

  function renderComfyCard(profile, meta, isActive) {
    const keyField = meta.hasKey ? `
      <div class="ms-api-card__field">
        <label class="ms-api-card__label" for="ms-comfy-key-${escapeHtml(profile.id)}">访问密钥（可选）</label>
        <input id="ms-comfy-key-${escapeHtml(profile.id)}" class="ms-api-card__input" data-ms-comfy-field="apiKey" type="password" autocomplete="off" value="${escapeHtml(profile.apiKey)}" placeholder="留空表示不需要" />
      </div>` : "";
    // 动态云端卡才给「名称」框与删除钮（内置 local/cloud 恒在，保 id 稳定：旧钉定与置顶键靠它）
    const removable = profile.kind !== "local" && profile.id !== LOCAL_ID && profile.id !== CLOUD_ID;
    const nameField = removable ? `
      <div class="ms-api-card__field">
        <label class="ms-api-card__label" for="ms-comfy-name-${escapeHtml(profile.id)}">名称</label>
        <input id="ms-comfy-name-${escapeHtml(profile.id)}" class="ms-api-card__input" data-ms-comfy-field="name" type="text" autocomplete="off" value="${escapeHtml(profile.name)}" placeholder="如 云端2" />
      </div>` : "";
    const pooled = inPool(profile.id);
    const status = runtime.status.get(profile.id) || { kind: "idle", text: "" };
    const resultClass = statusClass(status.kind);
    return `
      <article class="ms-api-card${isActive ? " is-active" : ""}${pooled ? " is-pooled" : ""}" data-comfy-id="${escapeHtml(profile.id)}">
        <div class="ms-api-card__header">
          <div class="ms-api-card__identity">
            <span class="ms-api-card__icon" aria-hidden="true">${meta.icon}</span>
            <span class="ms-api-card__name">${escapeHtml(profile.name)}</span>
            <span class="ms-api-card__badge">${escapeHtml(meta.badge)}</span>
            ${pooled ? '<span class="ms-comfy__pool-badge">任务池</span>' : ""}
          </div>
          <div class="ms-api-card__actions">
            <button type="button" class="ms-api-card__button" data-ms-comfy-action="test"${status.kind === "testing" ? " disabled" : ""}>${status.kind === "testing" ? "检测中…" : "测试连接"}</button>
            <button type="button" class="ms-api-card__button ms-api-card__button--enable${isActive ? " is-active" : ""}" data-ms-comfy-action="enable"${isActive ? " disabled" : ""} title="这张卡的「工作流列表」勾选只在这里维护；生成时是否用它由「加入任务池」或节点「后端」决定">${isActive ? "当前配置" : "设为当前"}</button>
            ${removable ? '<button type="button" class="ms-api-card__button ms-api-card__button--danger" data-ms-comfy-action="remove" title="删除这台机器（已勾选的工作流一并移除）">删除</button>' : ""}
          </div>
        </div>
        <div class="ms-api-card__form">
          <label class="ms-comfy__pool-row">
            <input type="checkbox" data-ms-comfy-pool="${escapeHtml(profile.id)}"${pooled ? " checked" : ""} />
            <span>加入任务池</span>
            <em>${pooled ? "生成时自动分配，会在多台之间并行摊任务" : "不进池：只能被节点「后端」下拉钉定使用"}</em>
          </label>
          <label class="ms-api-card__field">
            <span class="ms-api-card__label">服务地址</span>
            <input class="ms-api-card__input" data-ms-comfy-field="baseUrl" type="text" autocomplete="off" value="${escapeHtml(profile.baseUrl)}" placeholder="${escapeHtml(meta.placeholder)}" />
          </label>
          ${nameField}
          ${keyField}
          <p class="ms-comfy__hint">${escapeHtml(meta.hint)}</p>
          <p class="ms-comfy__result ${resultClass}"${status.text ? "" : " hidden"}>${escapeHtml(status.text)}</p>
          ${isActive ? workflowPanelMarkup(profile) : `<p class="ms-comfy__inactive">非当前配置：连接正常也读不到工作流，点右上「设为当前」才会列出并勾选。</p>`}
        </div>
      </article>`;
  }

  function poolSummaryHtml() {
    const members = POOL() ? POOL().poolMembers(comfyState) : (comfyState?.profiles || []).filter(p => inPool(p.id)).map(p => ({ name: p.name, base: normalizeComfyUrl(p.baseUrl) }));
    if (!members.length) return '<p class="ms-comfy__footnote">任务池是空的——自动分配会退回当前配置那一台。要并行就把多台机器勾进池。</p>';
    // 当前配置不在池里＝勾选来自 A 台、自动分配只派池内 B 台；工作流文件常只在 A 台→派 B 台读盘 404。
    // 主动说破，免得用户以为「设为当前」就真用当前那台（用户口径 20261223）。
    const active = activeComfyProfile();
    // members＝池内且地址有效的「可派」机器；active 不在其中＝勾选那台不会被自动分配派到
    const activePooled = active && members.some((m) => m.id === active.id);
    const warn = !activePooled && active
      ? `<b style="color:var(--ms-danger,#e5484d)">当前配置「${escapeHtml(active.name)}」不在任务池里</b>：自动分配只会派池内机器，而工作流勾选挂在当前配置上——文件不在被派那台会报「读取工作流失败 HTTP 404」。把当前配置也勾进池，或只留它一台进池。`
      : "";
    return `<p class="ms-comfy__footnote">${warn ? warn + " " : ""}任务池 ${members.length} 台：${members.map(m => escapeHtml(`${m.name}（${POOL() ? POOL().hostOf(m.base) : m.base}）`)).join("、")}。生成时挑队列最短的一台；单台自身仍是串行队列。</p>`;
  }

  function renderSection(force = false) {
    installStyles();
    const body = document.querySelector(".settings-modal__body");
    if (!body) return;
    // 打字期间绝不重写整块（同 text-api）：否则敲一个字就换掉聚焦框、第二个字符落空。
    if (!force && section?.contains(document.activeElement)) return;
    if (!section || !section.isConnected) {
      section = document.getElementById(SECTION_ID) || document.createElement("section");
      section.id = SECTION_ID;
    }
    section.className = "settings-section";
    const active = activeComfyProfile();
    const nextHtml = `
      <div class="settings-section__header">
        <h3>ComfyUI 设置</h3>
        <p>${active ? `当前配置：${escapeHtml(active.name)}` : "当前未指定配置"}。请求统一经本地 server.py 转发，无需修改 ComfyUI 的跨源启动参数。</p>
      </div>
      <div class="ms-comfy__body">
        <p class="ms-comfy__note">
          画布运行在浏览器里，ComfyUI 默认只放行同源请求，直接连接会被它拒绝。
          这里通过本机静态服务转发连接；测试时需要 server.py 正在运行。
        </p>
        <label class="ms-comfy__note" style="display:flex;align-items:center;gap:8px;cursor:pointer">
          <input type="checkbox" data-ms-comfy-takeover${readTakeoverPref() ? " checked" : ""} />
          存后删除原文件（生成图自动入库后，直接删除 ComfyUI 输出目录里的原件，不再存两份·不可还原·<b>只对本机地址生效</b>，云端机的原件会留在输出目录）
        </label>
        <div class="ms-comfy__list">
          ${(comfyState?.profiles || []).map(p => renderComfyCard(p, profileMeta(p.id), p.id === comfyState.activeId)).join("")}
        </div>
        <div class="ms-comfy__pool-bar">
          <button type="button" class="ms-comfy__workflows-button ms-comfy__workflows-button--primary" data-ms-comfy-action="add-cloud">＋ 添加一台云端 ComfyUI</button>
          ${poolSummaryHtml()}
        </div>
        <p class="ms-comfy__footnote">「当前配置」只决定在哪张卡上勾选工作流；实际提交给哪台由任务池（自动分配）或节点卡片的「后端」下拉（钉定某台）决定。配置仅保存在当前浏览器的本地存储中。</p>
      </div>
    `;
    if (force || section.__msComfyHtml !== nextHtml) {
      section.innerHTML = nextHtml;
      section.__msComfyHtml = nextHtml;
    }
    if (section.parentElement !== body || body.lastElementChild !== section) body.appendChild(section);
    (comfyState?.profiles || []).forEach(p => {
      applyStatusToDom(p.id);
      if (p.id === comfyState.activeId) {
        renderWorkflowPanel(p);
      }
    });
  }

  function settingsNav() { return document.querySelector(".settings-sidebar__nav"); }
  function settingsBody() { return document.querySelector(".settings-modal__body"); }

  function findApiTab(nav) {
    return [...nav.querySelectorAll(".settings-sidebar__item")].find(item => /API来源设置/.test(item.textContent || ""));
  }

  function updateTabState() {
    if (!tabButton) return;
    tabButton.classList.toggle("is-active", comfyActive);
    const saveButton = document.querySelector(".settings-modal__save-btn");
    if (saveButton) {
      if (!saveButton.dataset.msComfyOriginal) saveButton.dataset.msComfyOriginal = saveButton.textContent || "保存配置";
      // 同值赋 textContent 也会替换文本节点、产生 childList 记录：本函数由 sync() 每次调用，
      // 无条件写就是 observer→sync→observer 的 60fps 永动循环，会把打字中的输入框刷掉。
      const nextLabel = comfyActive ? "完成" : saveButton.dataset.msComfyOriginal;
      if (saveButton.textContent !== nextLabel) saveButton.textContent = nextLabel;
    }
  }

  function mountTabButton() {
    const nav = settingsNav();
    if (!nav) return false;
    if (tabButton && tabButton.isConnected && tabButton.parentElement === nav) { updateTabState(); return true; }
    const existing = document.getElementById(TAB_ID);
    if (existing && existing.parentElement === nav) { tabButton = existing; updateTabState(); return true; }
    const apiTab = findApiTab(nav);
    if (!apiTab) return false;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = TAB_ID;
    btn.className = "settings-sidebar__item";
    btn.dataset.comfyTab = "true";
    btn.innerHTML = '<span class="ms-comfy-tab-icon" aria-hidden="true">⚡</span><span>ComfyUI设置</span>';
    apiTab.after(btn);
    tabButton = btn;
    updateTabState();
    return true;
  }

  function deactivateComfy() {
    comfyActive = false;
    document.querySelector(".settings-modal__body")?.classList.remove(VIEW_CLASS);
    section?.remove();
    section = null;
    updateTabState();
  }

  function activateComfy() {
    const body = settingsBody();
    if (!body) return;
    comfyActive = true;
    document.querySelectorAll(".settings-sidebar__nav .settings-sidebar__item").forEach(el => el.classList.remove("is-active"));
    updateTabState();
    renderSection(true);
    body.classList.add(VIEW_CLASS);
    body.scrollTop = 0;
    const active = activeComfyProfile();
    if (active) ensureWorkflowList(active);
  }

  function sync() {
    syncQueued = false;
    const body = settingsBody();
    const nav = settingsNav();
    if (!body || !nav) {
      if (modalWasOpen) {
        modalWasOpen = false;
        comfyActive = false;
        tabButton = null;
        section = null;
      }
      return;
    }
    if (!modalWasOpen) {
      modalWasOpen = true;
      comfyActive = false;
    }
    mountTabButton();
    if (comfyActive) {
      renderSection();
      body.classList.add(VIEW_CLASS);
      updateTabState();
      const active = activeComfyProfile();
      if (active) ensureWorkflowList(active);
    } else {
      body.classList.remove(VIEW_CLASS);
      section?.remove();
      section = null;
      updateTabState();
    }
  }

  function queueSync() {
    if (syncQueued) return;
    syncQueued = true;
    window.requestAnimationFrame(sync);
  }

  function cardFor(target) {
    const card = target?.closest?.("[data-comfy-id]");
    if (!card) return null;
    const id = card.dataset.comfyId;
    const profile = comfyProfile(id);
    return profile ? { card, profile } : null;
  }

  async function testConnection(profile) {
    const invalid = comfyUrlError(profile.baseUrl);
    if (invalid) { setStatus(profile.id, "error", invalid); return; }
    const url = normalizeComfyUrl(profile.baseUrl);
    setStatus(profile.id, "testing", "正在连接…");
    try {
      const headers = {};
      if (profile.apiKey.trim()) headers["X-MS-Comfy-Key"] = profile.apiKey.trim();
      const response = await fetch(`${PROXY_PREFIX}system_stats?base=${encodeURIComponent(url)}`, { method: "GET", cache: "no-store", headers });
      const text = await response.text();
      let payload = null;
      try { payload = JSON.parse(text); } catch { payload = null; }
      if (!profileStillAt(profile.id, url)) return;
      if (!response.ok) { setStatus(profile.id, "error", `连接失败：${payload?.error || "HTTP " + response.status}`); return; }
      const version = payload?.system?.comfyui_version;
      setStatus(profile.id, "ok", `已连接${version ? ` · ComfyUI ${version}` : ""} · ${url}`);
    } catch (error) {
      if (!profileStillAt(profile.id, url)) return;
      setStatus(profile.id, "error", `连接失败：${error?.message || "网络异常"}。请确认本地服务 server.py 已启动。`);
    }
  }

  async function fetchWorkflows(profile, force = false) {
    const invalid = comfyUrlError(profile.baseUrl);
    if (invalid) {
      const cache = workflowCache(profile, true);
      if (cache && !cache.loading) {
        cache.error = invalid;
        cache.notice = null;
        renderWorkflowPanel(profile);
      }
      return;
    }
    const url = normalizeComfyUrl(profile.baseUrl);
    const existing = runtime.workflows.get(url);
    if (!force && (existing?.loading || existing?.loadedAt || existing?.attemptedAt)) return;
    const cache = {
      items: Array.isArray(existing?.items) ? existing.items : [],
      search: typeof existing?.search === "string" ? existing.search : "",
      loading: true,
      error: "",
      notice: null,
      loadedAt: existing?.loadedAt || 0,
      attemptedAt: existing?.attemptedAt || 0,
      detailLoading: "",
    };
    runtime.workflows.set(url, cache);
    renderWorkflowPanel(profile);
    try {
      const response = await fetch(
        `${PROXY_PREFIX}userdata?dir=workflows&recurse=true&split=false&full_info=true&base=${encodeURIComponent(url)}`,
        { method: "GET", cache: "no-store", headers: workflowHeaders(profile) },
      );
      const text = await response.text();
      let payload = null;
      try { payload = JSON.parse(text); } catch { payload = null; }
      if (!response.ok) throw new Error(payload?.error || `HTTP ${response.status}`);
      if (!Array.isArray(payload)) throw new Error("ComfyUI 返回的工作流列表格式无法识别");
      cache.items = payload
        .filter(item => item && typeof item.path === "string" && item.path.trim())
        .map(item => {
          const path = item.path.trim();
          return {
            path,
            name: workflowName(path),
            size: Number(item.size) > 0 ? Number(item.size) : 0,
            modified: Number(item.modified) > 0 ? Number(item.modified) : 0,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
      cache.loadedAt = Date.now();
      cache.attemptedAt = cache.loadedAt;
      cache.loading = false;
      cache.error = "";
      if (!cache.items.length) {
        cache.notice = { kind: "muted", text: "这个 ComfyUI 的 workflows 目录里还没有保存的工作流。" };
      }
    } catch (error) {
      cache.loading = false;
      cache.attemptedAt = Date.now();
      cache.error = `读取工作流失败：${error?.message || "网络异常"}。请确认 ComfyUI 正在运行，且 server.py 已重启。`;
    }
    if (runtime.workflows.get(url) === cache) renderWorkflowPanel(profile);
  }

  function ensureWorkflowList(profile) {
    if (!profile || comfyUrlError(profile.baseUrl)) return;
    const cache = workflowCache(profile);
    if (cache && (cache.loading || cache.loadedAt || cache.attemptedAt)) return;
    fetchWorkflows(profile);
  }

  // 多选：勾选即加入勾选列表，取消即移除；新增的会顺便读取校验一次
  async function toggleWorkflow(profile, index) {
    const invalid = comfyUrlError(profile.baseUrl);
    if (invalid) { setStatus(profile.id, "error", invalid); return; }
    const cache = workflowCache(profile, true);
    const item = cache?.items?.[index];
    if (!item) return;
    const url = normalizeComfyUrl(profile.baseUrl);
    const wasSelected = isWorkflowSelected(profile, item.path);
    toggleSelectedWorkflow(profile, item, url);
    if (wasSelected) {
      cache.notice = { kind: "", text: `已取消勾选「${item.name}」。` };
      saveComfyState();
      renderWorkflowPanel(profile);
      return;
    }
    cache.detailLoading = item.path;
    cache.error = "";
    cache.notice = null;
    renderWorkflowPanel(profile);
    try {
      const response = await fetch(
        `${PROXY_PREFIX}api/userdata/${encodeURIComponent(`workflows/${item.path}`)}?base=${encodeURIComponent(url)}`,
        { method: "GET", cache: "no-store", headers: workflowHeaders(profile) },
      );
      const text = await response.text();
      let payload = null;
      try { payload = JSON.parse(text); } catch { payload = null; }
      if (!response.ok) throw new Error(payload?.error || `HTTP ${response.status}`);
      const isApi = window.__MS_COMFY_WORKFLOW__?.isApiFormat(payload);
      if (!payload || (!Array.isArray(payload.nodes) && !isApi)) throw new Error("这个文件不是可执行的 ComfyUI 工作流（既无 nodes 数组，也不是 API 格式）");
      const nodeCount = isApi ? Object.keys(payload).length : payload.nodes.length;
      const list = profile.selectedWorkflows || [];
      const entry = list.find(one => one.path === item.path);
      if (entry) {
        entry.nodeCount = nodeCount;
        entry.size = item.size;
        entry.modified = item.modified;
        entry.fetchedAt = Date.now();
      }
      runtime.details.set(`${url}::${item.path}`, payload);
      saveComfyState();
      cache.detailLoading = "";
      cache.notice = { kind: "ok", text: `已勾选「${item.name}」：校验通过，共 ${nodeCount} 个节点。` };
    } catch (error) {
      // 校验失败时撤销这次勾选
      toggleSelectedWorkflow(profile, item, url);
      saveComfyState();
      cache.detailLoading = "";
      cache.error = `读取工作流失败：${error?.message || "网络异常"}。`;
    }
    renderWorkflowPanel(profile);
  }

  function handleAction(action, profile) {
    if (!profile) return;
    if (action === "test") { testConnection(profile); return; }
    if (action === "refresh-workflows") { fetchWorkflows(profile, true); return; }
    if (action === "select-all-workflows") {
      const cache = workflowCache(profile, true);
      const items = Array.isArray(cache?.items) ? cache.items : [];
      if (!items.length) return;
      const url = normalizeComfyUrl(profile.baseUrl);
      profile.selectedWorkflows = items.map(item => ({
        path: item.path,
        name: item.name,
        size: item.size,
        modified: item.modified,
        nodeCount: 0,
        fetchedAt: 0,
        baseUrl: url,
        enabled: false, // 全选＝批量登记勾选，同样默认未启用，点「启用所勾选」生效
      }));
      saveComfyState();
      cache.notice = { kind: "ok", text: `已勾选全部 ${items.length} 个工作流（未启用）。点「启用所勾选」一次性启用。` };
      renderWorkflowPanel(profile);
      return;
    }
    if (action === "enable-checked-workflows") {
      const pending = (profile.selectedWorkflows || []).filter(one => one.enabled === false);
      if (!pending.length) {
        const cache = workflowCache(profile, true);
        if (cache) cache.notice = { kind: "", text: "没有待启用的勾选：已勾选的工作流都已启用。" };
        renderWorkflowPanel(profile);
        return;
      }
      pending.forEach(one => { one.enabled = true; });
      saveComfyState();
      const cache = workflowCache(profile, true);
      if (cache) cache.notice = { kind: "ok", text: `已启用 ${pending.length} 个勾选的工作流，进入各页下拉。` };
      renderWorkflowPanel(profile);
      return;
    }
    if (action === "clear-workflow") {
      profile.selectedWorkflows = [];
      saveComfyState();
      const cache = workflowCache(profile, true);
      if (cache) cache.notice = { kind: "", text: "已清空勾选的工作流。" };
      renderWorkflowPanel(profile);
      return;
    }
    if (action === "remove") { removeCloudProfile(profile); return; }
    if (action === "enable") {
      if (comfyState.activeId === profile.id) return;
      runtime.details.clear();
      const invalid = comfyUrlError(profile.baseUrl);
      comfyState.activeId = profile.id;
      saveComfyState();
      renderSection(true);
      if (invalid) setStatus(profile.id, "error", `设为当前配置，但地址无效：${invalid}`);
      else {
        testConnection(profile);
        ensureWorkflowList(profile);
      }
    }
  }

  function handleClick(event) {
    const navItem = event.target?.closest?.(".settings-sidebar__item");
    if (navItem) {
      if (navItem.id === TAB_ID) {
        event.preventDefault();
        event.stopPropagation();
        activateComfy();
      } else if (comfyActive) {
        deactivateComfy();
      }
      return;
    }
    const workflowToggle = event.target?.closest?.("[data-ms-comfy-workflow-toggle]");
    if (workflowToggle && workflowToggle.closest(`#${SECTION_ID}`)) {
      // 钮在 label 内：不拦会连带翻转勾选框＝取消勾选（删记录），与「禁用」语义相反
      event.preventDefault();
      event.stopPropagation();
      const found = cardFor(workflowToggle);
      const cache = found && workflowCache(found.profile, true);
      const item = cache?.items?.[Number(workflowToggle.dataset.msComfyWorkflowToggle)];
      if (!found || !item) return;
      toggleWorkflowEnabled(found.profile, item.path);
      const off = (found.profile.selectedWorkflows || []).find(one => one.path === item.path)?.enabled === false;
      cache.notice = { kind: "", text: off ? `已停用「${item.name}」：保留勾选记录，不进任何下拉。` : `已启用「${item.name}」：进入各页下拉。` };
      renderWorkflowPanel(found.profile);
      return;
    }
    const workflowItem = event.target?.closest?.("[data-ms-comfy-workflow-index]");
    if (workflowItem && workflowItem.closest(`#${SECTION_ID}`)) {
      // 直接点勾选框：放行原生勾选，由 change 事件走 toggleWorkflow（拦了＝框没反应）
      if (event.target?.matches?.("[data-ms-comfy-workflow-check]")) return;
      event.preventDefault();
      const found = cardFor(workflowItem);
      if (found) toggleWorkflow(found.profile, Number(workflowItem.dataset.msComfyWorkflowIndex));
      return;
    }
    const addBtn = event.target?.closest?.('[data-ms-comfy-action="add-cloud"]');
    if (addBtn && addBtn.closest(`#${SECTION_ID}`)) {
      event.preventDefault();
      addCloudProfile();
      return;
    }
    const trigger = event.target?.closest?.("[data-ms-comfy-action]");
    if (!trigger || !trigger.closest(`#${SECTION_ID}`)) return;
    const found = cardFor(trigger);
    if (!found) return;
    handleAction(trigger.dataset.msComfyAction, found.profile);
  }

  // 新云卡走 cloud-<随机> id：内置 local/cloud 的 id 永不被占，旧 comfyBackendId 钉定
  // 与旧置顶键（`<profileId>::<path>`）都不会失效。
  function addCloudProfile() {
    const id = POOL() ? POOL().makeCloudId() : `cloud-${Date.now().toString(36)}`;
    const n = (comfyState?.profiles || []).filter(p => p.kind === "cloud").length;
    comfyState.profiles.push({ id, kind: "cloud", name: `云端${n}`, baseUrl: "", apiKey: "", selectedWorkflows: [] });
    saveComfyState();
    renderSection(true);
    setStatus(id, "idle", "填写 https 服务地址后点「测试连接」。");
  }

  function removeCloudProfile(profile) {
    if (!profile) return;
    if (profile.kind === "local" || profile.id === LOCAL_ID || profile.id === CLOUD_ID) return;
    comfyState.profiles = comfyState.profiles.filter(p => p.id !== profile.id);
    comfyState.poolIds = (comfyState.poolIds || []).filter(pid => pid !== profile.id);
    if (comfyState.activeId === profile.id) comfyState.activeId = "local";
    // 按 baseUrl 清 runtime 缓存，同址的别的卡不受影响
    const url = normalizeComfyUrl(profile.baseUrl);
    if (url) { runtime.workflows.delete(url); runtime.details.forEach((_v, k) => { if (k.startsWith(`${url}::`)) runtime.details.delete(k); }); }
    runtime.status.delete(profile.id);
    saveComfyState();
    renderSection(true);
  }

  function handleChange(event) {
    const takeover = event.target;
    if (takeover?.matches?.("[data-ms-comfy-takeover]")) {
      writeTakeoverPref(takeover.checked);
      return;
    }
    const poolBox = event.target;
    if (poolBox?.matches?.("[data-ms-comfy-pool]")) {
      const found = cardFor(poolBox);
      if (!found) return;
      const id = found.profile.id;
      const list = Array.isArray(comfyState.poolIds) ? comfyState.poolIds : (comfyState.poolIds = []);
      const index = list.indexOf(id);
      if (poolBox.checked && index < 0) list.push(id);
      if (!poolBox.checked && index >= 0) list.splice(index, 1);
      saveComfyState();
      renderSection(true); // 徽标与池概览要跟着变；勾选框不在文本输入路径上，强渲可接受
      return;
    }
    const checkbox = event.target;
    if (!checkbox?.matches?.("[data-ms-comfy-workflow-check]")) return;
    if (!checkbox.closest(`#${SECTION_ID}`)) return;
    const found = cardFor(checkbox);
    if (!found) return;
    toggleWorkflow(found.profile, Number(checkbox.dataset.msComfyWorkflowCheck));
  }

  function handleInput(event) {
    const input = event.target;
    if (!input || !input.closest(`#${SECTION_ID}`)) return;
    if ("msComfyWorkflowSearch" in (input.dataset || {})) {
      const found = cardFor(input);
      if (!found) return;
      const cache = workflowCache(found.profile, true);
      if (cache) cache.search = input.value;
      renderWorkflowPanel(found.profile);
      return;
    }
    if (!input.dataset?.msComfyField) return;
    const found = cardFor(input);
    if (!found) return;
    const { profile } = found;
    profile[input.dataset.msComfyField] = input.value;
    // 改地址不清勾选：此前每敲一个字符就按新址过滤一遍 selectedWorkflows 并落盘，
    // 历史条目 baseUrl 全失配＝「我勾的变成没勾了」且找不回。要清用面板「清空」按钮。
    saveComfyState();
    if (input.dataset.msComfyField === "baseUrl") {
      renderWorkflowPanel(profile);
      const id = profile.id;
      if (runtime.timers.has(id)) window.clearTimeout(runtime.timers.get(id));
      runtime.timers.set(id, window.setTimeout(() => {
        runtime.timers.delete(id);
        const current = comfyProfile(id);
        if (!current) return;
        testConnection(current);
        if (current.id === comfyState.activeId) fetchWorkflows(current, true);
      }, 700));
    }
  }

  // 设置整页（settings-page-patch）点原生 React 项时按此收口让位（实测补丁自身 click 让位
  // 在部分点击路径不触发，视图残留）。勿改名：跨文件契约。
  window.__MS_COMFY_PATCH__ = {
    version: "20261214-1",
    active: () => comfyActive,
    open: () => { activateComfy(); return comfyActive; },
    close: deactivateComfy,
  };

  function init() {
    comfyState = readComfyState();
    publishActiveComfy();
    installStyles();
    document.addEventListener("click", handleClick, true);
    document.addEventListener("input", handleInput);
    document.addEventListener("change", handleChange);
    // 跨同源 frame 同步：画布与「设置」各自缓存 comfyState，storage 事件让另一边重读生效。
    window.addEventListener("storage", (event) => {
      if (event.key !== COMFY_KEY) return;
      comfyState = readComfyState();
      publishActiveComfy();
      if (comfyActive) renderSection(true);
    });
    new MutationObserver(queueSync).observe(document.body, { childList: true, subtree: true });
    queueSync();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
