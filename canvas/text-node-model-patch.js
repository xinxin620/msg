(() => {
  const KEY = "manshiguang:canvas-text-api-profiles";
  const STYLE_ID = "ms-txt-models-style";
  const NATIVE_CLASS = "ms-txt-model-native";

  function readActiveProfile() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      return (data.profiles || []).find((p) => p.id === data.activeId) || null;
    } catch {
      return null;
    }
  }

  function getModels(profile) {
    // 节点下拉只列**已启用**模型（勾选≠启用；启用集＝selected−disabled，缺省＝全启用，与设置页一致）。
    const catalog = Array.isArray(profile?.modelCatalog) ? profile.modelCatalog : [];
    const selected = Array.isArray(profile?.selectedModels) ? profile.selectedModels : [];
    const disabled = new Set(Array.isArray(profile?.disabledModels) ? profile.disabledModels : []);
    const re = /tts|text-to-speech|speech|voice|audio[-_.]?(?:gen|synthesis)|t2a|cosyvoice|sambert|volctts|minimax[-_.]?tts|eleven|fish[-_.]?speech|chat[-_.]?tts|doubao[-_.]?speech|paraformer|whisper|transcri|ocr|embedding|rerank|moderation|realtime|safety/i;
    return selected.filter((m) => catalog.includes(m) && !disabled.has(m) && !re.test(m));
  }

  function persistModel(model) {
    if (typeof window.__MS_TEXT_API_PATCH__?.setModel === "function") {
      if (window.__MS_TEXT_API_PATCH__.setModel(model)) return;
    }
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      const profile = (data.profiles || []).find((p) => p.id === data.activeId);
      if (!profile || profile.textModel === model) return;
      profile.textModel = model;
      localStorage.setItem(KEY, JSON.stringify(data));
      window.dispatchEvent(new CustomEvent("manshiguang:text-api-model-changed", { detail: { model } }));
    } catch {}
  }

  function currentModel(profile, models) {
    // 与改写 buildRewrite 同一优先级：textModel 显式值 > 首个已启用 > 空（=不接管，
    // 走 bundle 默认，此时标签必须还原原生名，绝不能显示 catalog[0] 造成显示≠实发）。
    const configured = String(profile?.textModel || "").trim();
    if (configured) return configured;
    const catalog = Array.isArray(profile?.modelCatalog) ? profile.modelCatalog : [];
    const disabled = new Set(Array.isArray(profile?.disabledModels) ? profile.disabledModels : []);
    const selected = (Array.isArray(profile?.selectedModels) ? profile.selectedModels : [])
      .filter((m) => catalog.includes(m) && !disabled.has(m) && models.includes(m));
    return selected[0] || "";
  }

  // 当前启用的文本 API 地址：与模型列表同源（先读存储里的启用配置），
  // 内置云雾留空时才用补丁算出的生效地址（默认 api.openlux.ai）。
  function activeBaseUrl() {
    const profile = readActiveProfile();
    const stored = String(profile?.baseUrl || "").trim();
    if (stored) return stored;
    try {
      if (typeof window.__MS_TEXT_API_PATCH__?.activeBaseUrl === "function") {
        const base = String(window.__MS_TEXT_API_PATCH__.activeBaseUrl() || "").trim();
        if (base) return base;
      }
    } catch {
      /* 补丁尚未就绪时回退 */
    }
    return String(window.__MS_TEXT_API__?.baseUrl || "").trim();
  }


  function listHeaderText() {
    const base = activeBaseUrl();
    if (!base) return "";
    try {
      const host = new URL(base).host;
      return host ? "已选模型 · " + host : "";
    } catch {
      return "已选模型 · " + base.replace(/^[a-zA-Z]+:\/\//, "").replace(/\/+$/, "");
    }
  }

  function installStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .action-panel--text .action-panel__dropdown--model > .${NATIVE_CLASS} { display: none !important; }
      .ms-txt-model-list { display: flex; flex-direction: column; gap: 2px; }
      .ms-txt-model-list__header {
        padding: 6px 12px 8px;
        font-size: 11px;
        color: var(--text-tertiary, #8a8a8a);
        border-bottom: 1px solid var(--node-border, rgba(0, 0, 0, 0.08));
        margin-bottom: 4px;
      }
      .ms-txt-ref-strip {
        display: flex; align-items: center; gap: 6px;
        flex-wrap: wrap; padding: 6px 10px;
      }
      .ms-txt-ref-strip:empty { display: none; }
      .ms-txt-ref-chip {
        position: relative; width: 40px; height: 50px; flex: none;
        border-radius: 6px; overflow: hidden; background: #000;
        border: 1px solid var(--node-border, rgba(0, 0, 0, 0.18));
      }
      .ms-txt-ref-chip img { width: 100%; height: 100%; object-fit: contain; display: block; }
      .ms-txt-ref-chip.is-missing {
        display: flex; align-items: center; justify-content: center;
        background: #2a1f1e; border-color: #d15a4a;
      }
      .ms-txt-ref-chip__miss {
        padding: 2px 4px; font-size: 9px; line-height: 1.25; text-align: center;
        color: #ff9a8d; cursor: help;
      }
      .ms-txt-ref-chip__idx {
        position: absolute; left: 2px; top: 2px; padding: 1px 5px;
        border-radius: 999px; background: #000000c0; color: #fff; font-size: 10px;
      }
    `;
    document.head.appendChild(style);
  }

  function modelSelector(panel) {
    const selects = panel.querySelectorAll(".action-panel__model-select");
    return selects[0] || null;
  }

  function triggerSpan(select) {
    return [...select.children].find((node) => node.tagName === "SPAN") || null;
  }

  function setTriggerLabel(select, model) {
    if (!select || !model) return;
    const span = triggerSpan(select);
    if (!span) return;
    if (!span.dataset.msTextNativeLabel) span.dataset.msTextNativeLabel = span.textContent;
    if (span.textContent !== model) span.textContent = model;
  }

  function resetPanel(panel) {
    const select = modelSelector(panel);
    if (!select) return;
    const span = triggerSpan(select);
    if (span?.dataset.msTextNativeLabel) span.textContent = span.dataset.msTextNativeLabel;
    select.querySelectorAll("[data-ms-text-model-list]").forEach((node) => node.remove());
    select.querySelectorAll("." + NATIVE_CLASS).forEach((node) => node.classList.remove(NATIVE_CLASS));
    select.querySelectorAll(".action-panel__dropdown--model").forEach((dropdown) => {
      delete dropdown.dataset.msTextModelSignature;
    });
  }

  // 下拉列表项在模型名后追加价目表单价；价目表没有就显示裸名（不猜价）。
  // 只加列表项、不加触发器 span——patchTrigger 等靠 textContent===模型名 比对，加价会破判定。
  function priceSuffix(model) {
    try {
      return String(window.__MS_USAGE__?.priceLabel?.(activeBaseUrl(), model) || "");
    } catch {
      return "";
    }
  }

  function buildItem(model, isActive, onPick) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "action-panel__dropdown-item" + (isActive ? " active" : "");
    btn.dataset.msTextModel = model;

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.innerHTML = '<path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/>';

    const info = document.createElement("div");
    info.className = "action-panel__model-info";
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = model + priceSuffix(model);
    info.appendChild(name);

    btn.append(svg, info);
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onPick(model);
    });
    return btn;
  }

  function fillDropdown(select, dropdown, models, chosen) {
    const header = listHeaderText();
    const signature = [header, chosen, models.join(",")].join("|");
    if (dropdown.dataset.msTextModelSignature === signature) return;
    dropdown.dataset.msTextModelSignature = signature;

    dropdown.querySelector("[data-ms-text-model-list]")?.remove();
    [...dropdown.children].forEach((node) => {
      if (node.tagName === "BUTTON" && node.classList.contains("action-panel__dropdown-item")) {
        node.classList.add(NATIVE_CLASS);
      }
    });

    const list = document.createElement("div");
    list.className = "ms-txt-model-list";
    list.dataset.msTextModelList = "1";
    if (header) {
      const title = document.createElement("div");
      title.className = "ms-txt-model-list__header";
      title.textContent = header;
      list.appendChild(title);
    }
    models.forEach((model) => {
      list.appendChild(
        buildItem(model, model === chosen, (picked) => {
          setTriggerLabel(select, picked);
          persistModel(picked);
          dropdown.querySelectorAll("[data-ms-text-model]").forEach((item) => {
            item.classList.toggle("active", item.dataset.msTextModel === picked);
          });
          // 用原生选择器的点击关闭下拉，避免留下一个我方可视层。
          window.setTimeout(() => {
            if (dropdown.isConnected) select.click();
          }, 0);
        })
      );
    });
    dropdown.appendChild(list);
  }

  // 文本面板是浮动面板、无 data-id，但 bundle 保证它对应「当前唯一选中文本节点」，
  // 用 selectedNodeId 定位，再复刻 bundle qv 的上游图收集顺序（入边顺序→图片类→当前结果url）。
  // 注意：本 bundle 的 store（Jh）是闭包局部变量，window.Jh 不存在，必须像
  // comfy/video/image 补丁一样走 fiber 扫描。
  function findCanvasStore() {
    let fallbackReader = null;
    const rootEl = document.getElementById("root");
    if (!rootEl) return null;
    const containerKey = Object.keys(rootEl).find((k) => k.startsWith("__reactContainer$"));
    const startFiber = containerKey ? rootEl[containerKey] : null;
    if (!startFiber) return null;
    const stack = [startFiber];
    const seen = new Set();
    let visited = 0;
    while (stack.length && visited < 200000) {
      const fiber = stack.pop();
      if (!fiber || seen.has(fiber)) continue;
      seen.add(fiber);
      visited += 1;
      let hook = fiber.memoizedState;
      let guard = 0;
      while (hook && typeof hook === "object" && guard++ < 400) {
        // React 19 useSyncExternalStore 的活读取器挂在 hook.queue.getSnapshot；只扫
        // memoizedState/lastRenderedState 会拿到副本等「新增节点+改选中」后的冻结旧快照。
        if (hook.queue && typeof hook.queue.getSnapshot === "function") {
          let qState = null;
          try { qState = hook.queue.getSnapshot(); } catch (_) { qState = null; }
          if (qState && Array.isArray(qState.nodes) && typeof qState.replaceCanvasState === "function") {
            const q = hook.queue;
            return () => { try { const v = q.getSnapshot(); return v && Array.isArray(v.nodes) ? v : null; } catch (_) { return null; } };
          }
        }
        const candidates = [hook.memoizedState, hook.queue && hook.queue.lastRenderedState];
        for (const cand of candidates) {
          if (!cand || typeof cand !== "object" || Array.isArray(cand)) continue;
          if (typeof cand.getSnapshot === "function") {
            let latest = null;
            try { latest = cand.getSnapshot(); } catch (_) { latest = null; }
            if (latest && Array.isArray(latest.nodes) && typeof latest.replaceCanvasState === "function") {
              return () => {
                try {
                  const v = cand.getSnapshot();
                  return v && Array.isArray(v.nodes) ? v : null;
                } catch (_) { return null; }
              };
            }
            continue;
          }
          if (cand && Array.isArray(cand.nodes) && typeof cand.replaceCanvasState === "function" && !fallbackReader) {
            // 绝不能冻结捕获时的 cand：useState 每次更新都换新对象，冻结会让缩略图带
            // 停在扫描那一刻（实测：新连第 4 张不显示，刷新页面才变 4）。按 hook 现取。
            const hookRef = hook;
            fallbackReader = () => {
              const ms = hookRef.memoizedState;
              if (ms && Array.isArray(ms.nodes)) return ms;
              const lr = hookRef.queue && hookRef.queue.lastRenderedState;
              return lr && Array.isArray(lr.nodes) ? lr : null;
            };
          }
        }
        hook = hook.next;
      }
      if (fiber.child) stack.push(fiber.child);
      if (fiber.sibling) stack.push(fiber.sibling);
    }
    return fallbackReader;
  }

  // 每次现扫，绝不缓存 reader：React Fiber 成对轮换（current/alternate），缓存到的
  // fiber/hook 一旦变成被弃用的 alternate 就再也不更新，缩略图带会停在旧快照
  // （实测：连线后不涨，刷新页面才对）。comfy/video 卡片实时正是因为它每拍重扫。
  function canvasState() {
    const reader = findCanvasStore();
    return reader ? reader() : null;
  }

  // 口径与 bundle Nv 一致：localPath 优先（blob:/http 的 mediaUrl 刷新即失效，
  // 若让它赢过已落盘的 localPath，这张图就永远读不出来）
  function nodeImageUrl(node) {
    const d = (node && node.data) || {};
    const results = Array.isArray(d.results) ? d.results : [];
    const res = results[d.activeResultIndex || 0] || results[0] || null;
    return String((res && (res.localPath || res.mediaUrl || res.url)) || d.localPath || d.mediaUrl || "");
  }

  // 返回 [{url, node}]：url 为空表示该上游图当前取不到地址（bundle 实发同样会丢它），
  // 调用方必须画成占位格而不是静默跳过——否则「没连线」与「连了但读不到」看着一样。
  function orderedUpstreamImages(nodeId) {
    const st = canvasState();
    const out = [];
    if (!st || !Array.isArray(st.edges) || !Array.isArray(st.nodes) || !nodeId) return out;
    st.edges.filter((e) => e && e.target === nodeId).forEach((edge) => {
      const src = st.nodes.find((n) => n && n.id === edge.source);
      if (!src || !src.data) return;
      const c = String(src.data.category || "");
      const isImg = c === "image" || (c === "upload" && src.data.assetType === "image");
      if (!isImg) return;
      out.push({ url: nodeImageUrl(src), node: src });
    });
    return out;
  }

  function renderRefStrip(panel) {
    const st = canvasState();
    const selectedId = st && st.selectedNodeId;
    const node = st && selectedId ? st.nodes.find((n) => n && n.id === selectedId) : null;
    const isTextNode = node && String(node.data && node.data.category || "") === "text";
    const images = isTextNode ? orderedUpstreamImages(selectedId) : [];
    let strip = panel.querySelector(".ms-txt-ref-strip");
    if (!images.length) { if (strip) strip.remove(); return; }
    // 放在提示词区上方：插到「提示词 / 文本」label 前（label↔textarea 相邻关系不动，
    // 不与 image-inspector 的 ensureTextPromptLabel 重插逻辑抢位），兜底 textarea/壳前
    const anchor = panel.querySelector(".ms-text-prompt-label")
      || panel.querySelector(".ms-image-prompt-label")
      || panel.querySelector(".action-panel__prompt-input")
      || panel.querySelector(".action-panel__prompt-shell");
    if (!strip) {
      strip = document.createElement("div");
      strip.className = "ms-txt-ref-strip";
    }
    if (anchor && anchor.parentNode && (strip.nextSibling !== anchor || strip.parentNode !== anchor.parentNode)) {
      anchor.parentNode.insertBefore(strip, anchor);
    } else if (!anchor && strip.parentNode !== panel) {
      panel.insertBefore(strip, panel.firstChild);
    }
    const sig = images.map(x => x.url || "!" + (x.node && x.node.id)).join("\n");
    if (strip.dataset.sig === sig) return;
    strip.dataset.sig = sig;
    strip.innerHTML = "";
    images.forEach((item, i) => {
      const src = item.url;
      const chip = document.createElement("div"); chip.className = "ms-txt-ref-chip";
      const idx = document.createElement("span"); idx.className = "ms-txt-ref-chip__idx";
      idx.textContent = "图" + (i + 1);
      chip.appendChild(idx);
      strip.appendChild(chip);
      if (!src) {
        // 连了线但读不到地址：占位格 + 原因，绝不静默少一张
        chip.classList.add("is-missing");
        const tip = document.createElement("span");
        tip.className = "ms-txt-ref-chip__miss";
        const d = (item.node && item.node.data) || {};
        const why = /^(blob:|file:)/i.test(String(d.mediaUrl || d.localPath || ""))
          ? "地址失效"
          : "读不到图片地址";
        tip.textContent = why;
        tip.title = "节点 " + (item.node && item.node.id) + "\nmediaUrl=" + String(d.mediaUrl || "") + "\nlocalPath=" + String(d.localPath || "") + "\nresults=" + (Array.isArray(d.results) ? d.results.length : 0);
        chip.appendChild(tip);
        return;
      }
      const img = document.createElement("img"); img.alt = "";
      chip.appendChild(img);
      // blob: 地址刷新后必失效，加载失败要说出来而不是留个黑格
      img.addEventListener("error", () => {
        if (!strip.contains(chip)) return;
        chip.classList.add("is-missing");
        img.remove();
        const tip = document.createElement("span");
        tip.className = "ms-txt-ref-chip__miss";
        tip.textContent = /^(blob:|file:)/i.test(src) ? "地址失效" : "读不到";
        tip.title = src;
        chip.appendChild(tip);
      });
      if (/^(data:|https?:|blob:)/i.test(src)) { img.src = src; }
      else {
        const api = window.electronAPI;
        if (api && typeof api.readLocalMediaDataUrl === "function") {
          api.readLocalMediaDataUrl(src).then((u) => {
            if (!strip.contains(chip)) return;
            if (u) { img.src = u; return; }
            img.dispatchEvent(new Event("error"));
          }).catch(() => { if (strip.contains(chip)) img.dispatchEvent(new Event("error")); });
        } else if (strip.contains(chip)) img.dispatchEvent(new Event("error"));
      }
    });
  }

  function applyPanel(panel) {
    if (!panel) return;
    try { renderRefStrip(panel); } catch (_) {}
    const profile = readActiveProfile();
    const models = getModels(profile);
    if (!models.length) {
      resetPanel(panel);
      return;
    }

    const select = modelSelector(panel);
    if (!select) return;

    const chosen = currentModel(profile, models);
    if (chosen) setTriggerLabel(select, chosen);
    else {
      // 不接管（无显式模型名、无启用项）＝走 bundle 默认，标签必须还原原生名，
      // 残留上一次的模型名就是显示≠实发。
      const span = triggerSpan(select);
      if (span?.dataset.msTextNativeLabel) span.textContent = span.dataset.msTextNativeLabel;
    }

    const dropdown = select.querySelector(".action-panel__dropdown--model");
    if (dropdown) fillDropdown(select, dropdown, models, chosen);
  }

  function isTextModelDropdown(node) {
    if (!node || node.nodeType !== 1) return false;
    if (!node.classList?.contains("action-panel__dropdown--model")) return false;
    return Boolean(node.closest(".action-panel--text"));
  }

  installStyles();

  function applyAll() {
    document.querySelectorAll(".action-panel--text").forEach(applyPanel);
  }

  setTimeout(applyAll, 500);

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (isTextModelDropdown(node)) {
          applyPanel(node.closest(".action-panel--text"));
          continue;
        }
        if (node.matches?.(".action-panel--text")) {
          applyPanel(node);
          continue;
        }
        node.querySelectorAll?.(".action-panel--text, .action-panel--text .action-panel__dropdown--model").forEach((target) => {
          if (!target || !target.classList) return;
          applyPanel(target.classList.contains("action-panel--text") ? target : target.closest(".action-panel--text"));
        });
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  // 同一页面内在「文本API来源设置」里切换启用配置时，标题要跟着换。
  window.addEventListener("manshiguang:text-api-changed", applyAll);

  // 连线增删不会重渲染浮动文本面板，observer（只监听 addedNodes）漏触发；
  // 轮询兜底刷新缩略图带（renderRefStrip 内 sig 守卫，重复调用只比字符串不重建）。
  window.setInterval(() => {
    document.querySelectorAll(".action-panel--text").forEach((panel) => {
      try { renderRefStrip(panel); } catch (_) {}
    });
  }, 300);

  window.addEventListener("storage", (event) => {
    if (event.key === KEY) applyAll();
  });
})();
