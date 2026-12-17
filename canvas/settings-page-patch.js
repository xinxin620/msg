(() => {
  "use strict";

  // ⚠ 仅由 canvas/settings.html 加载，切勿加进 canvas/index.html。
  // 作用：把画布 bundle 的「模型与接口设置」弹窗铺成独立整页，作为工作台「设置」工作区；
  //   顶栏 `TOP_TABS` 是设置分区切换器（「API设置」侧栏只保留 5 个 API 分区；「SKILL 模板」侧栏只保留注入项），
  //   后续新增设置分区（如「常规」）往 TOP_TABS 加项并在 trimSections 按分区裁剪即可。
  // 原则：纯 CSS + 程序化打开弹窗，不改只读 bundle、不删 bundle 的 DOM 结构、不碰画布节点。
  //   经核实 isSettingsOpen 不在 bundle persist 的 partialize 白名单内，
  //   所以在这里打开弹窗不会写盘、也不会让画布那边自动弹窗。
  //   「常规设置/快捷键设置」与作者打赏区只在显示层隐藏（item.hidden），
  //   bundle 的 React 状态与数据读写完全不受影响，画布那边照常能配。
  //   显示层改名：「资产存储目录」卡在本页显「画布资产存储目录」（::before 前缀，不动 textContent，
  //   不破坏 api-profiles-patch 按原文匹配装饰；canvas/index.html 不载本补丁，画布内标题原样）。

  const STYLE_ID = "ms-settings-page-style";
  const BAR_ID = "ms-settings-page-bar";
  const ROOT_CLASS = "ms-settings-page";
  const OPEN_CLASS = "ms-sp-open";
  const SETTINGS_GEAR_TITLE = "模型与接口设置";
  // 顶栏分区 tab（工作台左栏为「设置」，本页按分区切换）；后续新增设置分区往这里加一项。
  const TOP_TABS = [
    { id: "api", label: "API设置" },
    { id: "general", label: "常用" },
    { id: "skill", label: "SKILL 模板" },
  ];
  // 本页不属于「API设置」的原生分区（按 label 精确匹配，避免误伤补丁注入的 API tab）。
  const OFF_PAGE_LABELS = ["常规设置", "快捷键设置"];
  // 「常用」分区反过来只显示这两项原生 React 分区，其余（含补丁注入的 tab）全部隐藏。
  const GENERAL_LABELS = /^(常规设置|快捷键设置)$/;
  // 上次停留的侧栏分区记在 localStorage（key=顶栏分区 id，value=侧栏项 DOM id，原生项无 id 记 label），
  // 再次进来恢复到同一页；没有记录才落该分区第一个可见项（用户口径「没有就默认第一个」）。
  // 顶栏分区（API设置/常用/SKILL）同样记忆，存在 `top` 键。
  const LAST_SECTION_KEY = "manshiguang:settings-last-section";

  function installStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      html.${ROOT_CLASS} body { overflow: hidden; }

      /* overlay 变成不透明舞台：盖住标题栏(z90)/侧栏(z68)/画布，无需逐条隐藏 chrome。
         pointer-events:none 让 overlay 自身的「点空白关闭」永远点不到；
         modal 内再恢复 pointer-events:auto，正常交互不受影响。 */
      html.${ROOT_CLASS} .settings-overlay {
        position: fixed; inset: 0; z-index: 1000;
        display: block; overflow: hidden; padding: 56px 0 0;
        background: var(--canvas-bg, #efece6);
        -webkit-backdrop-filter: none; backdrop-filter: none;
        pointer-events: none;
      }
      html.${ROOT_CLASS}[data-theme=dark] .settings-overlay {
        background: var(--canvas-bg);
      }
      /* 整页贴合：弹窗铺满顶栏以下全幅，去圆角/边框/阴影，不再像画布里的浮层卡片。 */
      html.${ROOT_CLASS} .settings-modal,
      html.${ROOT_CLASS} .settings-modal.settings-modal--sectioned {
        pointer-events: auto;
        width: 100%; max-width: none;
        height: 100%; max-height: none;
        margin: 0; border: 0; border-radius: 0;
        box-shadow: none;
        overflow: hidden;
      }

      /* 顶部条已经有标题，弹窗自带的「设置 + 叉」整条去掉；
         底部「保存配置」按钮的 onClick 就是关弹窗，一并隐藏，杜绝误关出口。 */
      html.${ROOT_CLASS} .settings-modal__header,
      html.${ROOT_CLASS} .settings-modal__footer { display: none !important; }

      /* 「资产存储目录」卡在工作台设置整页显示为「画布资产存储目录」——它是画布生成物落盘处，
         与导演台/数字人的项目目录授权无关，加「画布」前缀免得混淆。
         只靠 data 标记 + ::before 前缀，不改 textContent：api-profiles-patch 按原文匹配装饰不受影响，
         且 ROOT_CLASS 只在本页挂（canvas/index.html 不加载本补丁），画布内「常规设置」标题原样不变。 */
      html.${ROOT_CLASS} .vendor-card[data-ms-asset-card="1"] .vendor-name::before {
        content: "画布";
      }

      /* 画布卡授权徽标：React 原生卡不能注子节点，用 ::after 读 data 属性（同「画布」前缀套路）。
         未读到状态前（无 data-ms-canvas-badge-state）不渲染，免得闪空药丸。 */
      html.${ROOT_CLASS} .vendor-card[data-ms-asset-card="1"] .vendor-card__title[data-ms-canvas-badge-state]::after {
        content: attr(data-ms-canvas-badge);
        margin-left: 10px;
        padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 600;
        background: rgba(140,140,140,.14); color: var(--text-secondary, #8a7a67);
      }
      html.${ROOT_CLASS} .vendor-card[data-ms-asset-card="1"] .vendor-card__title[data-ms-canvas-badge-state="ok"]::after {
        background: rgba(22,138,91,.12); color: #168a5b;
      }
      html.${ROOT_CLASS} .vendor-card[data-ms-asset-card="1"] .vendor-card__title[data-ms-canvas-badge-state="warn"]::after {
        background: rgba(178,107,0,.14); color: #b26b00;
      }

      /* 本页只讲 API：常规/快捷键分区与作者打赏区隐藏。 */
      html.${ROOT_CLASS} .settings-sidebar__author { display: none !important; }
      html.${ROOT_CLASS} .settings-sidebar__nav { gap: 6px; }
      html.${ROOT_CLASS} .settings-sidebar__item {
        min-height: 40px; border-radius: 12px; font-size: 13px;
      }
      /* 原生 CSS 给 item 设了 display:flex，会盖掉 hidden 属性，这里显式断掉。 */
      html.${ROOT_CLASS} .settings-sidebar__item[hidden] { display: none !important; }
      html.${ROOT_CLASS} .settings-sidebar__title { display: none; }
      html.${ROOT_CLASS} .settings-sidebar { padding: 18px 14px; gap: 12px; }
      html.${ROOT_CLASS} .settings-modal__layout { grid-template-columns: 210px minmax(0, 1fr); }

      html.${ROOT_CLASS} #${BAR_ID} {
        position: fixed; top: 0; left: 0; right: 0; height: 56px; z-index: 1100;
        display: flex; align-items: center; padding: 0 24px;
        background: var(--panel-bg-strong, #fffdfaf2);
        border-bottom: 1px solid var(--panel-border, #8f7c6826);
        color: var(--text-primary, #2f251c);
        font: 13px/1.4 var(--font-body, "Microsoft YaHei UI", "Noto Sans SC", sans-serif);
        -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px);
      }
      /* 顶栏内容全幅铺开，与下方整页设置区左右对齐。 */
      #${BAR_ID} .ms-sp-inner {
        display: flex; align-items: center; gap: 14px; width: 100%;
      }
      #${BAR_ID} .ms-sp-mark {
        width: 30px; height: 30px; border-radius: 10px; flex: 0 0 auto;
        display: grid; place-items: center;
        background: linear-gradient(180deg, #3a3027, #241d17); color: #fff8f2;
        font-size: 15px;
      }
      html.${ROOT_CLASS}[data-theme=dark] #${BAR_ID} .ms-sp-mark {
        background: linear-gradient(180deg, var(--accent), var(--accent-hover));
        color: var(--accent-text);
      }
      #${BAR_ID} .ms-sp-copy { display: grid; gap: 1px; margin-right: 18px; min-width: 0; }
      #${BAR_ID} .ms-sp-tabs {
        display: flex; flex: 0 0 auto; gap: 4px; padding: 4px; margin-right: auto;
        border: 1px solid var(--panel-border, #8f7c6826); border-radius: 999px;
        background: var(--float-bg, #fff);
      }
      #${BAR_ID} .ms-sp-tabs button {
        padding: 6px 16px; border: 0; border-radius: 999px;
        background: transparent; color: var(--text-secondary, #8a7a67);
        box-shadow: none; font: 600 12px/1 var(--font-body, "Microsoft YaHei UI", "Noto Sans SC", sans-serif);
      }
      #${BAR_ID} .ms-sp-tabs button:hover { transform: none; box-shadow: none; color: var(--text-primary, #2f251c); }
      #${BAR_ID} .ms-sp-tabs button.is-active {
        background: var(--accent, #3a3027); color: var(--accent-text, #fff8f2);
      }
      #${BAR_ID} .ms-sp-title { font-weight: 700; font-size: 15px; letter-spacing: .01em; }
      #${BAR_ID} .ms-sp-hint {
        color: var(--text-secondary, #8a7a67); font-size: 12px; white-space: nowrap;
        overflow: hidden; text-overflow: ellipsis;
      }
      #${BAR_ID} button {
        border: 1px solid var(--accent, #241d17); border-radius: 999px; padding: 9px 20px;
        cursor: pointer; white-space: nowrap; flex: 0 0 auto;
        font: 600 13px/1 var(--font-body, "Microsoft YaHei UI", "Noto Sans SC", sans-serif);
        background: linear-gradient(180deg, var(--accent, #3a3027), var(--accent-hover, #241d17));
        color: var(--accent-text, #fff8f2);
        box-shadow: 0 12px 24px #372b2126;
        transition: transform .16s, box-shadow .16s, opacity .16s;
      }
      #${BAR_ID} button:hover { transform: translateY(-1px); box-shadow: 0 16px 28px #372b2133; }
      #${BAR_ID} button:disabled { opacity: .6; cursor: default; transform: none; }
      #${BAR_ID} .ms-sp-reopen,
      #${BAR_ID} .ms-sp-back {
        background: var(--float-bg, #fff); color: var(--text-primary, #3a3027);
        border-color: var(--panel-border-strong, #8f7c6840); box-shadow: none;
      }
      /* 「重新打开设置」仅在弹窗确实不在时出现（兜底；本 bundle 无 Escape 关弹窗）。 */
      html.${ROOT_CLASS}.${OPEN_CLASS} #${BAR_ID} .ms-sp-reopen { display: none; }
      html.${ROOT_CLASS}:not(.${OPEN_CLASS}) #${BAR_ID} .ms-sp-reopen { display: inline-block; }

      /* 导演台/数字人根目录卡：与「画布资产存储目录」卡同款结构（vendor-card__form > form-group >
         label + path-picker[只读 url-input + path-picker__btn]），样式全部复用 bundle 原生类，
         这里只补卡内间距/徽标/状态行。 */
      html.${ROOT_CLASS} .ms-roots-card { gap: 14px; }
      html.${ROOT_CLASS} .ms-roots-card .vendor-card__title { align-items: center; gap: 10px; }
      html.${ROOT_CLASS} .ms-roots-badge {
        padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 600;
        background: rgba(140,140,140,.14); color: var(--text-secondary, #8a7a67);
      }
      html.${ROOT_CLASS} .ms-roots-badge.is-ok { background: rgba(22,138,91,.12); color: #168a5b; }
      html.${ROOT_CLASS} .ms-roots-badge.is-warn { background: rgba(178,107,0,.14); color: #b26b00; }
      html.${ROOT_CLASS} .ms-roots-card .form-group > label svg { flex: 0 0 auto; }
      /* 根卡路径是展示值非可编辑输入，bundle 默认 --text-secondary 太浅（看着像空框），改主文字色 */
      html.${ROOT_CLASS} .ms-roots-card input.url-input { cursor: default; word-break: break-all; color: var(--text-primary, #2f251c); -webkit-text-fill-color: currentColor; }
      html.${ROOT_CLASS} .ms-roots-status { min-height: 16px; font-size: 12px; }

      @media (max-width: 900px) {
        html.${ROOT_CLASS} .settings-modal__layout { grid-template-columns: 1fr; }
        html.${ROOT_CLASS} .settings-sidebar { border-right: 0; border-bottom: 1px solid #8f7c681a; }
        #${BAR_ID} .ms-sp-hint { display: none; }
      }
    `;
    document.head.appendChild(style);
  }

  function settingsStore() {
    try {
      return typeof window.Jh === "function" && typeof window.Jh.getState === "function"
        ? window.Jh
        : null;
    } catch {
      return null;
    }
  }

  // 打开弹窗：优先 store API（与视图无关，home 视图也能开），回退点齿轮。
  function ensureOpen() {
    const store = settingsStore();
    if (store) {
      try {
        if (!store.getState().isSettingsOpen) store.getState().toggleSettings(true);
        return;
      } catch {
        /* store 形态异常，落到齿轮回退 */
      }
    }
    const gear = [...document.querySelectorAll(".sidebar__icon-btn")].find(
      (el) => (el.title || "").indexOf(SETTINGS_GEAR_TITLE) >= 0,
    );
    if (gear) gear.click();
  }

  // 当前顶栏分区；后续新增分区时在这里扩展并按分区裁剪侧栏。
  // 上次停在哪个顶栏分区也记忆，恢复失败（分区被删）回落第一个。
  let topTab = (() => {
    const stored = readLastSections().top;
    return TOP_TABS.some((tab) => tab.id === stored) ? stored : TOP_TABS[0].id;
  })();

  // 侧栏分区记忆：key=顶栏分区 id，value=侧栏项 id（注入项有 id）或 label（原生项无 id）。
  function sectionKeyOf(item) {
    const id = (item?.id || "").trim();
    return id || (item?.textContent || "").trim();
  }
  function readLastSections() {
    try {
      const raw = window.localStorage.getItem(LAST_SECTION_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  function rememberSection(tab, item) {
    if (!item) return;
    try {
      const map = readLastSections();
      const key = sectionKeyOf(item);
      if (!key || map[tab] === key) return;
      map[tab] = key;
      window.localStorage.setItem(LAST_SECTION_KEY, JSON.stringify(map));
    } catch {
      // 存不下只影响下次恢复，不打断当前操作。
    }
  }
  // 归一：去空白。原生项 label 会被别的补丁改名（「API 来源设置」→「图片API来源设置」），
  // 再给一个「包含」兜底，避免旧记忆因改名失效。
  const normalizeKey = (value) => String(value || "").replace(/\s+/g, "");
  function restoreSection(visible, tab) {
    const key = readLastSections()[tab];
    if (!key) return null;
    const exact = visible.find((item) => sectionKeyOf(item) === key);
    if (exact) return exact;
    const norm = normalizeKey(key);
    if (!norm) return null;
    const byNorm = visible.find((item) => normalizeKey(sectionKeyOf(item)) === norm);
    if (byNorm) return byNorm;
    if (norm === "API来源设置" || norm === "图片API来源设置") {
      // 旧记忆可能存改名前的「API 来源设置」：只认图片 API，别落到文本/视频/语音项。
      return (
        visible.find((item) => normalizeKey(sectionKeyOf(item)) === "图片API来源设置") || null
      );
    }
    return null;
  }

  // 该落哪一项：有记忆 → 记忆项；记忆失效/无记忆 → 第一个可见项
  // （用户口径「记录上次选中的，没有就默认第一个」，不再保留 bundle 自带的默认项）。
  function pickVisibleTarget(visible, tab) {
    const target = restoreSection(visible, tab) || visible[0];
    if (!target) return null;
    return target.classList.contains("is-active") ? null : target;
  }

  // 同一个目标 1.2 秒内只点一次：React 尚未接管时点了不会有 is-active，
  // 既不能和 MutationObserver 成环，也不能就此放弃（超时后允许重试）。
  // 上限 6 次/分区：侧栏项几秒内还没出现 is-active 说明补丁未接管，别无限重试造成整页重渲染抖动。
  const restoreTries = {};
  function tryRestoreClick(nav, target, tab) {
    if (!target) {
      nav.__msSpPick = null;
      return false;
    }
    if ((restoreTries[tab] || 0) >= 6) return false;
    const pick = nav.__msSpPick;
    if (pick && pick.item === target && Date.now() - pick.at < 1200) return false;
    restoreTries[tab] = (restoreTries[tab] || 0) + 1;
    nav.__msSpPick = { item: target, at: Date.now() };
    target.click();
    return true;
  }

  function selectTopTab(id) {
    topTab = id;
    rememberSection("top", { id });
    // 顶栏切走分区时侧栏项只是 hidden，点不到 → 各分区补丁的「点别的项就 deactivate」不会触发。
    // 显式广播一次，SKILL 分区靠它让位（否则 body 上的 ms-skill-view 会一直遮着 API 内容）。
    window.dispatchEvent(
      new CustomEvent("manshiguang:settings-tab-changed", { detail: { tab: id } }),
    );
    sync();
  }

  // 显示层裁掉非当前分区的侧栏项，并保证当前停在分区内容上。
  function trimSections() {
    const nav = document.querySelector(".settings-sidebar__nav");
    if (!nav) return;
    if (topTab === "skill") {
      trimSkillSections(nav);
      return;
    }
    if (topTab === "general") {
      trimGeneralSections(nav);
      return;
    }
    const offLabels = topTab === "api" ? OFF_PAGE_LABELS : [];
    const visible = [];
    [...nav.querySelectorAll(".settings-sidebar__item")].forEach((item) => {
      const label = (item.textContent || "").trim();
      // 「SKILL 模板」不是 API 分区，停在 API设置 时一并隐藏。
      const offPage =
        item.id === "ms-skill-tab-btn" || offLabels.some((text) => label === text);
      item.hidden = offPage;
      if (!offPage) visible.push(item);
    });
    if (!visible.length) return;
    tryRestoreClick(nav, pickVisibleTarget(visible, "api"), "api");
  }

  // 「常用」分区：侧栏只剩 bundle 原生的「常规设置 / 快捷键设置」两项 React 分区，
  // 补丁注入的 API tab 与「SKILL 模板」项全部隐藏。点原生项会触发各补丁捕获监听里的
  // deactivate（非自身项被点 → 撤 VIEW_CLASS 并清 section），API 视图自然让位。
  // 默认落上次停留项，没有记录才落第一项（「常规设置」），同样 1.2s 节流防 observer 成环。
  function trimGeneralSections(nav) {
    const visible = [];
    [...nav.querySelectorAll(".settings-sidebar__item")].forEach((item) => {
      const onPage = GENERAL_LABELS.test((item.textContent || "").trim());
      item.hidden = !onPage;
      if (onPage) visible.push(item);
    });
    if (!visible.length) return;
    tryRestoreClick(nav, pickVisibleTarget(visible, "general"), "general");
  }

  // SKILL 模板分区：侧栏只剩 settings-skill-patch 注入的「SKILL 模板」项。
  // 该项由补丁自己接管点击（不属 React 分区），所以这里只负责隐藏其余项 + 没激活时点它一次，
  // 同样用 1.2s 节流防 MutationObserver 成环。补丁尚未加载时不动侧栏，避免空白页。
  function trimSkillSections(nav) {
    const skillItem = nav.querySelector("#ms-skill-tab-btn");
    if (!skillItem) return;
    [...nav.querySelectorAll(".settings-sidebar__item")].forEach((item) => {
      item.hidden = item !== skillItem;
    });
    if (skillItem.classList.contains("is-active")) {
      nav.__msSpPick = null;
      return;
    }
    const pick = nav.__msSpPick;
    if (pick && pick.item === skillItem && Date.now() - pick.at < 1200) return;
    nav.__msSpPick = { item: skillItem, at: Date.now() };
    skillItem.click();
  }

  function flash(el, text) {
    if (!el) return;
    const original = el.textContent;
    el.textContent = text;
    el.disabled = true;
    window.setTimeout(() => {
      el.textContent = original;
      el.disabled = false;
    }, 1800);
  }

  // 「应用到画布」：在 iframe 里通知工作台重载画布 frame；独立标签页只给手动提示，不伪造同步。
  function applyToCanvas(button) {
    const inFrame = window.self !== window.top;
    if (inFrame) {
      try {
        window.parent.postMessage(
          { source: "manshiguang-canvas-settings", type: "apply-to-canvas" },
          window.location.origin,
        );
        flash(button, "已通知画布重载");
        return;
      } catch {
        /* postMessage 失败落到手动提示 */
      }
    }
    flash(button, "设置已保存，请手动刷新画布标签页");
  }

  function ensureBar() {
    let bar = document.getElementById(BAR_ID);
    if (bar) return bar;
    bar = document.createElement("div");
    bar.id = BAR_ID;
    bar.innerHTML =
      '<span class="ms-sp-inner">' +
      '<span class="ms-sp-mark" aria-hidden="true">⚙</span>' +
      '<span class="ms-sp-copy">' +
      '<span class="ms-sp-title">设置</span>' +
      '<span class="ms-sp-hint">与画布共用同一份本地配置；资产目录和「从本地恢复」仍在画布「常规设置」里</span>' +
      "</span>" +
      '<span class="ms-sp-tabs" role="tablist" aria-label="设置分区">' +
      TOP_TABS.map((tab) =>
        '<button type="button" role="tab" data-tab="' + tab.id + '">' + tab.label + "</button>",
      ).join("") +
      "</span>" +
      '<button type="button" class="ms-sp-back" hidden>返回</button>' +
      '<button type="button" class="ms-sp-reopen">重新打开设置</button>' +
      '<button type="button" class="ms-sp-apply">应用到画布</button>' +
      "</span>";
    bar.querySelectorAll(".ms-sp-tabs button").forEach((button) => {
      button.addEventListener("click", () => selectTopTab(button.dataset.tab));
    });
    bar.querySelector(".ms-sp-reopen").addEventListener("click", ensureOpen);
    bar.querySelector(".ms-sp-apply").addEventListener("click", (event) => {
      applyToCanvas(event.currentTarget);
    });
    // 「返回」显隐与文案由外壳推进来（settings-back-target）：有来源才显示「返回××」，
    // 直接开在工作台设置 tab（无来源）时保持隐藏；独立标签页（非嵌入）永远隐藏。
    const backBtn = bar.querySelector(".ms-sp-back");
    if (window.self !== window.top) {
      backBtn.addEventListener("click", () => {
        try {
          window.parent.postMessage(
            { source: "manshiguang-canvas-settings", type: "settings-back" },
            window.location.origin,
          );
        } catch (_) { /* 外壳已卸载 */ }
      });
      // 建栏即向外壳要当前来源（外壳随后变更也会主动推）。
      try {
        window.parent.postMessage(
          { source: "manshiguang-canvas-settings", type: "settings-hello" },
          window.location.origin,
        );
      } catch (_) { /* 外壳已卸载 */ }
    }
    if (pendingBackTarget !== null) applyBackTarget(pendingBackTarget);
    document.body.appendChild(bar);
    return bar;
  }

  const BAR_HINTS = {
    api: "与画布共用同一份本地配置；资产目录、快捷键与「从本地恢复」在「常用」分区",
    general: "资产存储目录、工作流并发、生成文件命名、自动保存文本与图片保存格式；与画布「常规设置」同一份数据",
    skill: "提示词模板在本页管理，画布文本节点卡片直接选用；自定义模板存当前浏览器，可导出 JSON 备份",
  };

  function sync() {
    document.documentElement.classList.add(ROOT_CLASS);
    const bar = ensureBar();
    bar.querySelectorAll(".ms-sp-tabs button").forEach((button) => {
      button.classList.toggle("is-active", button.dataset.tab === topTab);
    });
    // 文案没变就不写：textContent 赋值即使同值也会替换文本节点，
    // 挂在 body 上的 MutationObserver 会因此永动（sync→改DOM→observer→sync）。
    const hint = bar.querySelector(".ms-sp-hint");
    const hintText = BAR_HINTS[topTab] || BAR_HINTS.api;
    if (hint && hint.textContent !== hintText) hint.textContent = hintText;
    const open = !!document.querySelector(".settings-overlay");
    document.documentElement.classList.toggle(OPEN_CLASS, open);
    if (!open) {
      ensureOpen();
      return;
    }
    trimSections();
    markAssetCard();
    tryFocusSection();
  }

  // 给「资产存储目录」卡打 data 标记（供 CSS 加「画布」前缀，见 installStyles）。
  // 只 setAttribute 不改 textContent；observer 只听 childList，属性写入不会成环。
  // React 重渲染会抹掉标记，sync 再补——幂等。
  function markAssetCard() {
    const name = [...document.querySelectorAll(".vendor-name")].find(
      (el) => el.textContent.trim() === "资产存储目录",
    );
    const card = name && name.closest(".vendor-card");
    if (card && card.dataset.msAssetCard !== "1") card.dataset.msAssetCard = "1";
    renderCanvasBadge();
    refreshCanvasBadge();
    ensureStorageRootsCards(card);
  }

  /* ===== 存储根卡：与画布卡同款独立卡×4（仅设置整页，画布内弹窗不出现） ===== */
  const ROOT_DOMAINS = [
    { id: "story", title: "剧情导演台存储目录", subdir: "导演台", hint: "项目落 根\\导演台\\<项目名>\\剧集\\…", hintFlat: "所选目录名＝导演台，项目直接落 根\\<项目名>\\剧集\\…（不再套子层）" },
    { id: "motion", title: "数字人视频存储目录", subdir: "数字人", hint: "两层落 根\\数字人\\<项目>\\<作品>\\…", hintFlat: "所选目录名＝数字人，两层落 根\\<项目>\\<作品>\\…（不再套子层）" },
    { id: "workshop", title: "图片工坊存储目录", subdir: "图片工坊", hint: "工坊出图落 根\\图片工坊\\出图\\<主题>\\<卡>\\（消费页＝工作台→图片工坊）", hintFlat: "所选目录名＝图片工坊，出图直接落 根\\出图\\…（不再套子层）" },
    { id: "voices", title: "音色库存储目录", subdir: "音色库", hint: "音色素材落 根\\音色库\\…（功能接入前仅占位授权）", hintFlat: "所选目录名＝音色库，素材直接落 根\\…（不再套子层）" },
  ];
  const rootCardId = (domain) => `ms-roots-card-${domain}`;
  const rootsState = { story: null, motion: null, workshop: null, voices: null, canvas: undefined, busy: "", busyOpen: "" };

  // 画布卡（bundle 原生只读）授权态：直读同库 bridge:default（web-bridge 的键），只 query 不弹窗。
  // sync 每帧/800ms 都跑，IDB 连接别反复开——节流 2s，且同一时刻只跑一次。
  let canvasReadAt = 0;
  let canvasReading = false;
  function refreshCanvasBadge() {
    if (canvasReading || Date.now() - canvasReadAt < 2000) return;
    canvasReading = true;
    canvasReadAt = Date.now();
    readCanvasRootState()
      .then((st) => { rootsState.canvas = st; renderCanvasBadge(); })
      .finally(() => { canvasReading = false; });
  }

  function readCanvasRootState() {
    return new Promise((resolve) => {
      try {
        const rq = indexedDB.open("manshiguang-canvas-bridge", 1);
        rq.onsuccess = () => {
          const db = rq.result;
          try {
            const tx = db.transaction("directoryHandles", "readonly");
            const get = tx.objectStore("directoryHandles").get("bridge:default");
            get.onsuccess = async () => {
              const handle = get.result?.handle;
              let st = null;
              if (handle) {
                st = { granted: true };
                if (typeof handle.queryPermission === "function") {
                  try { st.granted = (await handle.queryPermission({ mode: "read" })) === "granted"; } catch (_) { st.granted = false; }
                }
              }
              db.close();
              resolve(st);
            };
            get.onerror = () => { db.close(); resolve(null); };
            tx.onabort = () => { db.close(); resolve(null); };
          } catch (_) { db.close(); resolve(null); }
        };
        rq.onerror = () => resolve(null);
      } catch (_) { resolve(null); }
    });
  }

  // 画布卡标题行补同款徽标。画布卡是 bundle 原生 React 节点，往里 appendChild 会被协调打乱，
  // 改用与「画布」前缀同套的 data 属性 + CSS ::after（content:attr），只写属性不注子节点。
  function renderCanvasBadge() {
    const card = document.querySelector('.vendor-card[data-ms-asset-card="1"]');
    const title = card && card.querySelector(".vendor-card__title");
    if (!title) return;
    const st = rootsState.canvas;
    if (st === undefined) return; // 首次 IDB 读取没回来前不显，免得闪「未授权」
    const badge = st ? (st.granted ? "已授权" : "需重新授权") : "未授权";
    const state = st ? (st.granted ? "ok" : "warn") : "none";
    if (title.dataset.msCanvasBadge !== badge) title.dataset.msCanvasBadge = badge;
    if (title.dataset.msCanvasBadgeState !== state) title.dataset.msCanvasBadgeState = state;
  }

  // 读各域根记录（story-fs 同源同库）；只 query 不弹窗。
  async function refreshRootsState() {
    const FS = window.__MS_STORY_FS__;
    if (!FS) return;
    for (const d of ROOT_DOMAINS) {
      try {
        const rec = await FS.getRootRecord(d.id);
        let granted = false;
        if (rec?.handle?.queryPermission) {
          try { granted = (await rec.handle.queryPermission({ mode: "read" })) === "granted"; } catch (_) {}
        } else if (rec?.handle) {
          granted = true;
        }
        // subdir 快照：空＝「容器即根」塌陷（授权目录名==层名），回显不带 \`\\导演台\` 尾巴
        const subdir = rec?.handle ? await FS.effectiveSubdir(d.id) : d.subdir;
        rootsState[d.id] = rec?.handle ? { name: rec.name || "已授权目录", granted, handle: rec.handle, subdir } : null;
      } catch (_) {
        rootsState[d.id] = null;
      }
    }
    renderRootsCards();
  }

  const escAttr = (v) => String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

  function rootCardHtml(d) {
    const st = rootsState[d.id];
    const badge = st ? (st.granted ? "已授权" : "需重新授权") : "未授权";
    // 塌陷态（根名==层名）：项目/作品直接落根下，回显只到根名，不再拼子层
    const path = st ? (st.subdir ? `${st.name}\\${st.subdir}` : st.name) : `未选择（授权后自动建 ${d.subdir}\\）`;
    const hint = st && !st.subdir ? d.hintFlat : d.hint;
    return `
      <div class="vendor-card__header">
        <div class="vendor-card__title">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon-server" aria-hidden="true">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"></path>
          </svg>
          <span class="vendor-name">${d.title}</span>
          <span class="ms-roots-badge ${st ? (st.granted ? "is-ok" : "is-warn") : ""}">${badge}</span>
        </div>
      </div>
      <div class="vendor-card__form">
        <div class="form-group">
          <label>
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path>
            </svg>
            本地根目录
          </label>
          <div class="path-picker">
            <input class="url-input" type="text" readonly value="${escAttr(path)}" title="${escAttr(hint)}">
            <button type="button" class="path-picker__btn" data-ms-roots-action="pick" data-ms-roots-domain="${d.id}" ${rootsState.busy === d.id ? "disabled" : ""}>${rootsState.busy === d.id ? "等待选择…" : (st ? "更换根目录" : "选择根目录")}</button>
            <button type="button" class="path-picker__btn" data-ms-roots-action="inspect" data-ms-roots-domain="${d.id}" ${st && st.granted ? "" : "disabled"} title="${st && st.granted ? `查看已授权根目录「${escAttr(st.name)}」的内容（浏览器安全限制：网页不能打开资源管理器）` : "尚未授权根目录，无法查看"}">${rootsState.busyOpen === d.id ? "读取中…" : "查看目录"}</button>
          </div>
          <p class="form-hint">${hint}。授权一次后新建免系统弹框，与画布/另一域互不影响。</p>
          <div class="ms-roots-status" role="status" aria-live="polite"></div>
        </div>
      </div>`;
  }

  function renderRootsCards() {
    for (const d of ROOT_DOMAINS) {
      const card = document.getElementById(rootCardId(d.id));
      if (!card) continue;
      const html = rootCardHtml(d);
      if (card.__msRenderedHtml !== html) {
        card.innerHTML = html;
        card.__msRenderedHtml = html;
      }
    }
  }

  function setRootsStatus(domain, text, isBad) {
    const el = document.querySelector(`#${rootCardId(domain)} .ms-roots-status`);
    if (!el) return;
    el.textContent = text || "";
    el.style.color = isBad ? "#b42318" : "var(--text-secondary, #8a7a67)";
  }

  // 判断 target 是否就是 root 或在其子树内（FSA 无绝对路径，只能自根向下遍历 isSameEntry 比对）。
  // 限深 4/预算 600 项（用户树浅：根→导演台/数字人→项目→剧集）；超预算按「不在根内」保守处理。
  async function isWithinRoot(root, target, maxDepth = 4, budget0 = 600) {
    try {
      if (typeof root.isSameEntry === "function" && (await root.isSameEntry(target))) return true;
    } catch (_) { return false; }
    if (typeof root.entries !== "function" || typeof target.isSameEntry !== "function") return false;
    let budget = budget0;
    const stack = [[root, 0]];
    while (stack.length) {
      const [dir, depth] = stack.pop();
      try {
        for await (const [, child] of dir.entries()) {
          if (--budget <= 0) return false;
          if (child.kind !== "directory") continue;
          if (await child.isSameEntry(target)) return true;
          if (depth + 1 < maxDepth) stack.push([child, depth + 1]);
        }
      } catch (_) { /* 子目录读不了就跳过该支 */ }
    }
    return false;
  }

  async function handleRootsAction(domain) {
    const FS = window.__MS_STORY_FS__;
    if (!FS) { setRootsStatus(domain, "目录模块未加载，请刷新页面", true); return; }
    rootsState.busy = domain;
    renderRootsCards();
    // startIn 必须在任何 await 前同步取（picker 是手势链首个 await）：弹框开在当前根内。
    const prev = rootsState[domain] || null;
    const startIn = prev?.handle || null;
    try {
      // 根授权＝当前 frame 手势栈内直弹（picker 只弹不写库，确认后才 saveRootHandle）。
      const handle = await FS.pickRootHandle(domain, { startIn });
      // 换根守卫（用户定规则）：选中的必须是当前根本身或其子目录——都在自己管理的树里，放行；
      // 根外的目录（如 新建文件夹）多半是误选，先确认，取消＝旧根原样不动。
      if (prev?.handle && !(await isWithinRoot(prev.handle, handle))) {
        const ok = window.confirm(
          `「${handle.name || "未命名"}」不在当前根目录「${prev.name}」里面。\n\n` +
          `确定要把根目录换成它吗？换后新项目落「${handle.name || "新根"}\\」及其子层，旧根下已有项目不再显示。\n` +
          `若只是想重新授权「${prev.name}」，点「取消」，在弹框里选中它本身即可。`
        );
        if (!ok) {
          rootsState.busy = "";
          renderRootsCards();
          setRootsStatus(domain, `已取消，根目录仍是「${prev.name}」`);
          return;
        }
      }
      const rec = await FS.saveRootHandle(domain, handle);
      rootsState.busy = "";
      await refreshRootsState();
      setRootsStatus(domain, `已授权「${rec?.name || ""}」`);
    } catch (error) {
      rootsState.busy = "";
      const cancelled = error && error.name === "AbortError";
      renderRootsCards();
      if (!cancelled) setRootsStatus(domain, `授权失败：${error?.message || error}`, true);
    }
  }

  // 「查看目录」：浏览器拿不到根目录绝对路径、根目录也不在 server 白名单，
  // 无法真开资源管理器——与画布卡「打开目录」在本地服务不可用时的退化一致，
  // 改为复用 api-profiles-patch 的目录查看弹层（manshiguang:directory-inspected）。
  async function handleRootsInspect(domain) {
    const FS = window.__MS_STORY_FS__;
    if (!FS) { setRootsStatus(domain, "目录模块未加载，请刷新页面", true); return; }
    rootsState.busyOpen = domain;
    renderRootsCards();
    const detail = { directoryName: "", directories: [], files: [], truncated: false, error: "" };
    try {
      const rec = await FS.getRootRecord(domain);
      const handle = rec?.handle;
      if (!handle) throw new Error("尚未授权根目录，请先点击「选择根目录」");
      // 桩数据/降级记录没有目录 API：别把 TypeError 抛给用户，引导重新授权即可。
      if (typeof handle.entries !== "function") throw new Error("根目录记录不是有效的授权句柄，请重新选择根目录");
      if (typeof handle.queryPermission === "function") {
        let state = await handle.queryPermission({ mode: "read" });
        if (state !== "granted" && typeof handle.requestPermission === "function") {
          state = await handle.requestPermission({ mode: "read" });
        }
        if (state !== "granted") throw new Error("根目录授权已失效，请重新选择根目录");
      }
      detail.directoryName = rec.name || "已授权根目录";
      const MAX = 120;
      for await (const [name, child] of handle.entries()) {
        if (detail.directories.length + detail.files.length >= MAX) { detail.truncated = true; break; }
        (child.kind === "directory" ? detail.directories : detail.files).push(name);
      }
      detail.directories.sort((a, b) => a.localeCompare(b, "zh-CN"));
      detail.files.sort((a, b) => a.localeCompare(b, "zh-CN"));
    } catch (error) {
      detail.error = error?.message || String(error);
    }
    rootsState.busyOpen = "";
    renderRootsCards();
    const label = ROOT_DOMAINS.find((d) => d.id === domain)?.title || "根目录";
    detail.title = `${label}：${detail.directoryName || "未选择"}`;
    window.dispatchEvent(new CustomEvent("manshiguang:directory-inspected", { detail }));
  }

  function handleRootsCardClick(event) {
    const btn = event.target instanceof Element ? event.target.closest("[data-ms-roots-action]") : null;
    if (!btn || !btn.closest(".ms-roots-card")) return;
    event.preventDefault();
    event.stopPropagation();
    if (btn.dataset.msRootsAction === "pick") void handleRootsAction(btn.dataset.msRootsDomain);
    else if (btn.dataset.msRootsAction === "inspect") void handleRootsInspect(btn.dataset.msRootsDomain);
  }

  let rootsClickBound = false;
  function ensureStorageRootsCards(assetCard) {
    if (!document.documentElement.classList.contains(ROOT_CLASS)) return; // 仅设置整页
    const FS = window.__MS_STORY_FS__;
    if (!FS || !assetCard) {
      ROOT_DOMAINS.forEach((d) => document.getElementById(rootCardId(d.id))?.remove());
      return;
    }
    // 顺序：画布卡 → 导演台卡 → 数字人卡 → 图片工坊卡 → 音色库卡 →（API配置存储卡，由 api-profiles-patch 接在本卡链尾）。
    // ⚠ 两补丁对插槽顺序有约定：本补丁锚画布卡，api-profiles-patch 锚最后一张根卡；
    // 两边各让各的才不互踢（互踢＝每帧重挂，真鼠标 hover/click 全灭）。
    let anchor = assetCard;
    for (const d of ROOT_DOMAINS) {
      let card = document.getElementById(rootCardId(d.id));
      if (!card) {
        card = document.createElement("div");
        card.id = rootCardId(d.id);
        card.className = "vendor-card ms-roots-card";
      }
      if (card.previousElementSibling !== anchor) {
        anchor.insertAdjacentElement("afterend", card);
      }
      anchor = card;
    }
    renderRootsCards();
    void refreshRootsState();
    if (!rootsClickBound) {
      rootsClickBound = true;
      document.addEventListener("click", handleRootsCardClick, true);
    }
  }

  // 工作台转发的「定位某分区」请求（剧情导演台点顶栏文本 API 徽标）：
  // 冷启动时 React 弹窗与侧栏要几秒才挂出来，原先固定 15×200ms 重试会中途放弃
  // （表现为「分区确实选中了，但页面没滚到目标」）。改为记下待定位项，交给
  // sync()（MutationObserver + 800ms 轮询）继续尝试，直到分区补丁 open() 成功
  // ——open() 内部会把启用配置卡滚进视野；或用户切走顶栏分区时作废。
  // 节流 400ms：open() 失败会 showStatus 改 DOM，不节流会和 observer 形成热循环。
  let pendingFocus = "";
  let focusTriedAt = 0;

  function focusSection(section) {
    if (section !== "text-api") return;
    if (topTab !== "api") selectTopTab("api");
    pendingFocus = section;
    focusTriedAt = 0;
    tryFocusSection();
  }

  function tryFocusSection() {
    if (!pendingFocus || topTab !== "api") {
      pendingFocus = "";
      return false;
    }
    if (Date.now() - focusTriedAt < 400) return false;
    focusTriedAt = Date.now();
    const patch = window.__MS_TEXT_API_PATCH__;
    if (patch && typeof patch.open === "function" && patch.open()) {
      pendingFocus = "";
      return true;
    }
    return false;
  }

  // 外壳推进来的「返回」目标（label=来源工作区名，空=无来源直接开设置）：
  // 顶栏还没建时记下，ensureBar 建好后由 pendingBackTarget 应用。
  let pendingBackTarget = null;

  function applyBackTarget(label) {
    pendingBackTarget = label;
    const bar = document.getElementById(BAR_ID);
    const backBtn = bar && bar.querySelector(".ms-sp-back");
    if (!backBtn) return;
    backBtn.hidden = !label;
    if (label) {
      backBtn.textContent = "返回" + label;
      backBtn.title = "返回「" + label + "」工作区";
    }
  }

  window.addEventListener("message", (event) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || data.source !== "manshiguang-studio") return;
    if (data.type === "focus-section") { focusSection(data.section); return; }
    if (data.type === "settings-back-target") applyBackTarget(String(data.label || ""));
  });

  let observer = null;
  function boot() {
    installStyles();
    ensureOpen();
    sync();
    // 用户点了哪个侧栏项就记哪个（各补丁在捕获阶段 stopPropagation，这里用 capture 抢在它们之前）。
    // 顶栏按钮也在本页自己挂的 click 里处理，顶部条不拦冒泡，这里同一次点击可顺带更新 topTab 记忆；
    // 顶栏已由 selectTopTab 记过，这里只更新侧栏分区。
    document.addEventListener(
      "click",
      (event) => {
        const item = event.target?.closest?.(".settings-sidebar__item");
        if (!item || item.hidden) return;
        // 原生 React 项（无 id＝图片API/常规/快捷键）被点：
        // 1) 强制让位——各补丁自己的 click 让位在可信点击路径实测不触发（textActive 残留→
        //    其 sync 每帧把视图/高亮加回来，表现＝点图片内容还是文本、双高亮、发黏）。
        //    这里直接调各补丁 close() 收口，不依赖它们的自处理。
        // 2) 同步补高亮——React 的 activeSection 没变不会重渲染，is-active 只能本页补；
        //    必须在 capture 同步段做（延到宏任务会被 observer→trimSections 误判「无激活项」再点回旧记忆）。
        if (!item.id) {
          ["__MS_TEXT_API_PATCH__", "__MS_VIDEO_API_PATCH__", "__MS_VOICE_API_PATCH__",
           "__MS_COMFY_PATCH__", "__MS_USAGE__", "__MS_SKILL_TEMPLATES__"].forEach((name) => {
            const patch = window[name];
            try {
              // deactivate 全部幂等 null-safe；active 缺省（skill 未导出）时直接 close。
              if (patch && typeof patch.close === "function" && patch.active?.() !== false) patch.close();
            } catch (_) { /* 某补丁收口失败不影响其余 */ }
          });
          document
            .querySelectorAll(".settings-sidebar__nav .settings-sidebar__item.is-active")
            .forEach((el) => el !== item && el.classList.remove("is-active"));
          item.classList.add("is-active");
        }
        // 记忆只认真人点击：本补丁自动恢复的合成点击（isTrusted=false）不能写记忆，
        // 否则「记忆项还没挂出来 → 暂点第一个」会把用户上次的选择冲掉。
        if (!event.isTrusted) return;
        restoreTries[topTab] = 0;
        rememberSection(topTab, item);
      },
      true,
    );
    if (!observer) {
      observer = new MutationObserver(sync);
      observer.observe(document.body, { childList: true, subtree: true });
    }
    // store 可能在首帧后才 hydrate，短轮询兜住时序，可重入不重复注入。
    window.setInterval(sync, 800);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
