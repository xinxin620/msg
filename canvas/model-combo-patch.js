// 模型名「可搜索下拉」共享组件：把 text/video/voice 三个 API 补丁里的「模型名」纯手输框
// 升级为「手输 + 从已拉取模型点选」。原生 <select>/datalist 弹出层由系统绘制、CSS 管不到，
// 所以自绘面板（同剧情导演台 combo 一套做法）。
// 依赖：各 API 补丁导出 modelChoices(profileId) → { all:[], selected:[] }，筛选口径留在补丁自己手里。
// 用法：补丁无需改渲染逻辑，本文件监听 focusin 自动增强匹配到的输入框。
(() => {
  "use strict";

  const STYLE_ID = "ms-model-combo-style";
  const PANEL_ID = "ms-model-combo-panel";

  const TARGETS = [
    { sel: 'input[data-ms-text-field="textModel"]', patch: "__MS_TEXT_API_PATCH__", idAttr: "data-text-id" },
    { sel: 'input[data-ms-video-field="videoModel"]', patch: "__MS_VIDEO_API_PATCH__", idAttr: "data-video-id" },
    { sel: 'input[data-ms-voice-field="voiceModel"]', patch: "__MS_VOICE_API_PATCH__", idAttr: "data-voice-id" },
    // 图片 API 卡用 data-ms-field + data-profile-id（与上面三个不同命名）
    { sel: 'input[data-ms-field="imageModel"]', patch: "__MS_API_PROFILES_PATCH__", idAttr: "data-profile-id" },
  ];

  let panel = null;
  let listHost = null;
  let countEl = null;
  let current = null; // { input, wrap, target }
  let rows = [];
  let activeIndex = -1;
  // 面板打开后用户敲的字才用来筛；打开瞬间留空 → 列出全部、只高亮当前值，
  // 否则点箭头会因为框里已有值只显示那一条，没法「浏览挑选」。
  let filterText = "";

  function installStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .ms-mc-wrap { position: relative; display: block; width: 100%; }
      .ms-mc-wrap .ms-mc-input { padding-right: 34px; }
      .ms-mc-toggle { position: absolute; top: 50%; right: 6px; display: grid; width: 26px; height: 26px; place-items: center; border-radius: 8px; color: #8d7868; cursor: pointer; transform: translateY(-50%); transition: background 160ms ease, color 160ms ease, transform 160ms ease; }
      .ms-mc-toggle:hover { background: #8f7c6814; color: #ff6a1a; }
      .ms-mc-toggle:focus-visible { outline: 0; box-shadow: 0 0 0 3px #ff6a1a2e; color: #ff6a1a; }
      .ms-mc-toggle svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; pointer-events: none; }
      .ms-mc-wrap.is-open .ms-mc-toggle { color: #ff6a1a; transform: translateY(-50%) rotate(180deg); }
      #${PANEL_ID} { position: fixed; z-index: 2147483000; display: flex; flex-direction: column; gap: 6px; box-sizing: border-box; padding: 8px; border: 1px solid #8f7c6833; border-radius: 14px; background: #fffdfa; box-shadow: 0 18px 40px #2f251c2e; }
      #${PANEL_ID}[hidden] { display: none; }
      .ms-mc-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; padding: 0 4px; color: #8d7868; font-size: 11px; }
      .ms-mc-list { display: flex; flex-direction: column; gap: 5px; max-height: 260px; overflow: auto; }
      .ms-mc-opt { display: flex; align-items: center; gap: 8px; width: 100%; box-sizing: border-box; padding: 7px 9px; border: 1px solid #8f7c681f; border-radius: 10px; background: #fff; color: #3a2f27; font: inherit; font-size: 12px; text-align: left; cursor: pointer; transition: border-color 140ms ease, background 140ms ease, color 140ms ease; }
      .ms-mc-opt:hover, .ms-mc-opt.is-active { border-color: #ff6a1a80; background: #fff4ec; color: #d9530d; }
      .ms-mc-name { min-width: 0; overflow: hidden; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
      .ms-mc-tag { margin-left: auto; flex: 0 0 auto; padding: 2px 6px; border-radius: 999px; background: #8f7c6814; color: #8d7868; font-size: 9px; line-height: 1.4; }
      .ms-mc-tag.is-on { background: #e9f7ef; color: #217a50; }
      .ms-mc-empty { padding: 8px 6px; color: #8d7868; font-size: 11px; line-height: 1.6; }
    `;
    document.head.appendChild(style);
  }

  function ensurePanel() {
    if (panel && panel.isConnected) return panel;
    panel = document.createElement("div");
    panel.id = PANEL_ID;
    panel.setAttribute("role", "listbox");
    panel.hidden = true;
    const head = document.createElement("div");
    head.className = "ms-mc-head";
    const title = document.createElement("span");
    title.textContent = "点选模型，也可直接手输";
    countEl = document.createElement("span");
    head.append(title, countEl);
    listHost = document.createElement("div");
    listHost.className = "ms-mc-list";
    panel.append(head, listHost);
    document.body.appendChild(panel);
    return panel;
  }

  function targetFor(input) {
    return TARGETS.find((t) => input.matches(t.sel)) || null;
  }

  function choicesFor(input) {
    const target = targetFor(input);
    if (!target) return { all: [], selected: [] };
    const patch = window[target.patch];
    if (typeof patch?.modelChoices !== "function") return { all: [], selected: [] };
    const card = input.closest("[" + target.idAttr + "]");
    try {
      return patch.modelChoices(card?.getAttribute(target.idAttr) || "");
    } catch {
      return { all: [], selected: [] };
    }
  }

  function enhance(input) {
    if (!input || input.__msMc) return input;
    const target = targetFor(input);
    if (!target) return input;
    const parent = input.parentElement;
    if (!parent) return input;
    const wrap = document.createElement("span");
    wrap.className = "ms-mc-wrap";
    parent.insertBefore(wrap, input);
    wrap.appendChild(input);
    input.classList.add("ms-mc-input");
    const toggle = document.createElement("span");
    toggle.className = "ms-mc-toggle";
    toggle.setAttribute("role", "button");
    toggle.tabIndex = 0;
    toggle.title = "从已拉取模型中选择";
    toggle.setAttribute("aria-label", "从已拉取模型中选择");
    toggle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
    wrap.appendChild(toggle);
    input.__msMc = { wrap, toggle, target };
    toggle.addEventListener("pointerdown", (e) => e.stopPropagation());
    toggle.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (current?.input === input && !panel.hidden) close();
      else open(input);
    });
    toggle.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle.click(); }
    });
    input.addEventListener("keydown", onInputKeydown);
    input.addEventListener("blur", () => {
      // 点面板项时 blur 先于 click，延迟关闭交给全局 pointerdown；这里只兜「Tab 走开」
      window.setTimeout(() => {
        if (current?.input !== input) return;
        if (document.activeElement === input || panel?.contains(document.activeElement)) return;
        close();
      }, 0);
    });
    return input;
  }

  function onInputKeydown(event) {
    const input = event.target;
    if (!input.__msMc) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (panel?.hidden) { open(input); return; }
      move(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (panel?.hidden) return;
    if (event.key === "Escape") { event.preventDefault(); close(); return; }
    if (event.key === "Enter") {
      if (activeIndex >= 0 && rows[activeIndex]) { event.preventDefault(); commit(rows[activeIndex].model); }
      else close();
      return;
    }
    if (event.key === "Tab") close();
  }

  function enhanceAll(root) {
    const scope = root && root.querySelectorAll ? root : document;
    TARGETS.forEach((t) => {
      scope.querySelectorAll(t.sel).forEach(enhance);
    });
  }

  function open(input) {
    enhance(input);
    ensurePanel();
    current = { input, wrap: input.__msMc.wrap, target: input.__msMc.target };
    render();
    panel.hidden = false;
    current.wrap.classList.add("is-open");
    position();
    // 聚焦并全选：直接打字即替换筛选；不打字则列出全部、只高亮当前值
    if (document.activeElement !== input) input.focus();
    input.select();
  }

  function close() {
    if (current) current.wrap.classList.remove("is-open");
    current = null;
    activeIndex = -1;
    filterText = "";
    if (panel) panel.hidden = true;
  }

  function render() {
    if (!current || !panel) return;
    const input = current.input;
    // 宿主补丁整块重渲染（启用/新增/删除卡）会换掉输入框，旧引用已脱离文档 → 收面板
    if (!input.isConnected) { close(); return; }
    const { all, selected } = choicesFor(input);
    const value = String(input.value || "").trim();
    const typed = filterText.trim().toLowerCase();
    const picked = typed ? all.filter((m) => m.toLowerCase().includes(typed)) : all.slice();
    // 已勾选的排前面，其余按原名排序
    const on = new Set(selected);
    picked.sort((a, b) => (Number(on.has(b)) - Number(on.has(a))) || a.localeCompare(b));
    rows = [];
    activeIndex = -1;
    listHost.replaceChildren();
    if (!picked.length) {
      const empty = document.createElement("div");
      empty.className = "ms-mc-empty";
      empty.textContent = all.length
        ? "没有匹配「" + filterText.trim() + "」的模型，可直接用输入框里的值。"
        : "还没有拉到模型列表：填好密钥与 Base URL 会自动拉取，也可以直接手输模型名。";
      listHost.appendChild(empty);
    } else {
      picked.forEach((model, index) => {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "ms-mc-opt" + (model === value ? " is-active" : "");
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", model === value ? "true" : "false");
        row.title = model;
        const name = document.createElement("span");
        name.className = "ms-mc-name";
        name.textContent = model;
        row.appendChild(name);
        if (model === value) {
          const tag = document.createElement("span");
          tag.className = "ms-mc-tag is-on";
          tag.textContent = "当前";
          row.appendChild(tag);
        } else if (on.has(model)) {
          const tag = document.createElement("span");
          tag.className = "ms-mc-tag";
          tag.textContent = "已勾选";
          row.appendChild(tag);
        }
        row.addEventListener("pointerdown", (e) => e.preventDefault());
        row.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); commit(model); });
        if (model === value) activeIndex = index;
        listHost.appendChild(row);
        rows.push({ model, el: row });
      });
      if (activeIndex < 0 && rows.length) setActive(0);
    }
    countEl.textContent = all.length ? `可选 ${picked.length} / 共 ${all.length}` : "未拉取列表";
    position();
  }

  function setActive(index) {
    rows.forEach((r, i) => r.el.classList.toggle("is-active", i === index));
    activeIndex = index;
    rows[index]?.el.scrollIntoView({ block: "nearest" });
  }

  function move(delta) {
    if (!rows.length) return;
    const next = (activeIndex + delta + rows.length) % rows.length;
    setActive(next);
  }

  function commit(model) {
    if (!current) return;
    const input = current.input;
    close(); // 先关：置空 current，随后派发的 input 事件不会让面板重渲染
    input.value = model;
    // 走 input 事件让宿主补丁的委托 handleInput 落盘，不各补丁再写一份保存逻辑
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  }

  function position() {
    if (!current || !panel || panel.hidden) return;
    const rect = current.input.getBoundingClientRect();
    if (!rect.width) { close(); return; }
    panel.style.left = "0px";
    panel.style.top = "0px";
    const width = Math.max(rect.width, 260);
    panel.style.width = width + "px";
    const pad = 8;
    const left = Math.min(Math.max(rect.left, pad), window.innerWidth - width - pad);
    const below = window.innerHeight - rect.bottom;
    const height = panel.offsetHeight;
    if (below < height + 12 && rect.top > below) {
      panel.style.top = "auto";
      panel.style.bottom = Math.max(window.innerHeight - rect.top + 6, pad) + "px";
    } else {
      panel.style.bottom = "auto";
      panel.style.top = Math.min(rect.bottom + 6, Math.max(window.innerHeight - height - pad, pad)) + "px";
    }
    panel.style.left = left + "px";
  }

  // 宿主补丁异步拉到模型后调用：面板开着就就地刷新列表
  function sync() {
    if (current && !panel?.hidden) render();
  }

  document.addEventListener(
    "focusin",
    (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement)) return;
      if (!targetFor(input)) return;
      enhance(input);
    },
    true,
  );
  // 卡片是宿主补丁按需渲染的：用 MutationObserver 主动给新出现的模型框套上箭头，
  // 用户不点输入框也能直接点箭头选（focusin 只在聚焦后才补，箭头会「看不见」）。
  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches?.(TARGETS.map((t) => t.sel).join(","))) enhance(node);
        else enhanceAll(node);
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  enhanceAll(document);
  document.addEventListener(
    "input",
    (event) => {
      if (!current || event.target !== current.input || panel?.hidden) return;
      // 面板开着时用户敲的字 = 筛选词（打开瞬间 filterText 为空，故列出全部）
      filterText = event.target.value;
      render();
    },
    true,
  );
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!current || panel?.hidden) return;
      if (event.target === current.input) return;
      if (current.wrap.contains(event.target) || panel.contains(event.target)) return;
      close();
    },
    true,
  );
  window.addEventListener("resize", close);
  window.addEventListener("scroll", position, true);

  installStyles();

  window.__MS_MODEL_COMBO__ = {
    version: "20261128-1",
    sync,
    enhance,
    close,
  };
})();
