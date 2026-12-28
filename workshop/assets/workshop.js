// 图片工坊视图层：任务卡网格 + 双后端出图编排 + workshop 根落盘 + 任务台账接线。
// 链路复用：出图 __MS_STORY_IMG__（ComfyUI refs 已加）、落盘 __MS_STORY_FS__（wroot: 域）、
// 台账 __MS_TASK_JOBS__（module:"workshop"）、卡片模型与命名 __MS_WORKSHOP_DATA__。
// 硬边界：单机队列串行属预期；一次生成钉同一台（story-img 内部）；拒绝一律 throw Error(中文) 上卡。
(() => {
  "use strict";

  const D = () => window.__MS_WORKSHOP_DATA__;
  const FS = () => window.__MS_STORY_FS__;
  const IMG = () => window.__MS_STORY_IMG__;
  const JOBS = () => window.__MS_TASK_JOBS__;

  const $ = (sel, root) => (root || document).querySelector(sel);
  const body = $("#wsBody");
  const toastEl = $("#wsToast");
  const topicBar = $("#topicBar");
  const topicPills = $("#topicPills");

  const RATIO_OPTIONS = ["auto", "1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"];
  const RES_OPTIONS = ["1K", "2K", "4K"];
  const MAX_REF_MB = 10;

  const state = {
    cards: [],
    topic: "__all__",
    search: "",         // 标题/提示词关键词（小写比对）
    size: "standard",
    sub: "",            // workshop 根塌陷快照（effectiveSubdir），拼路径用
    root: { granted: false, name: "" },
    comfy: { ready: false, missing: [], workflows: [], loading: false, listed: false },
    wfTpls: [],           // data/wf-templates.json（image 类进工坊下拉；卡上 wfSel 现解，不落卡副本）
    tplsLoaded: false,    // 模板表载成才允许判 tpl: 选择「失效」（boot 首渲染早于 refreshBackends，防误清）
    api: { transits: [], profileId: "" },
    slotProbe: new Map(), // workflowPath -> 有无参考图槽（null=未探/探败）
  };
  const running = new Map(); // cardId -> { ctrl, jobIds:Set }
  // 「存后删除原文件」（story 02 同款）：图成功落盘后删 ComfyUI 输出目录原件，防双份。
  // 全局开关默认开；未授权存储根＝没落盘，绝不删。清理失败静默不拦生成（宁留双份不误伤）。
  const TAKEOVER_KEY = "manshiguang:workshop:comfy-takeover";
  let comfyTakeover = true;
  try { comfyTakeover = localStorage.getItem(TAKEOVER_KEY) !== "0"; } catch (_) {}
  // 收尾兜底动作，成不成图都已落盘：任何未删/失败一律静默（宁留双份不误伤），绝不弹红条打扰生成结果。
  function takeOverComfySource(src) {
    if (!src || !src.name) return;
    fetch("/__comfy_cleanup/", {
      method: "POST", headers: { "Content-Type": "application/json" }, mode: "same-origin",
      body: JSON.stringify({ base: src.base, files: [src] }),
    }).catch(() => {});
  }
  let beatTimer = null;
  let toastTimer = null;
  let refTargetCard = null;  // 参考图弹层当前卡
  let detailCard = null;
  let localPickFiles = [];   // 参考图弹层「本地文件」暂存

  function toast(text, bad) {
    toastEl.textContent = text;
    toastEl.hidden = false;
    toastEl.classList.toggle("is-bad", !!bad);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3200);
    if (bad && JOBS() && JOBS().logError) { try { JOBS().logError("workshop", text); } catch (_) {} }
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = String(text);
    return node;
  }
  function svgIcon(id) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#" + id);
    svg.appendChild(use);
    return svg;
  }
  const stop = (fn) => (event) => { event.stopPropagation(); fn(event); };
  const findCard = (id) => state.cards.find((c) => c.id === id) || null;
  function saveIndex() {
    state.cards.forEach((c) => { c.updatedAt = c.updatedAt || Date.now(); });
    D().persistCards(state.cards);
  }
  function touch(card) { card.updatedAt = Date.now(); saveIndex(); }

  /* ===== 顶栏：存储根 + 后端就绪 ===== */
  async function refreshRoot() {
    const F = FS();
    try {
      const rec = await F.getRootRecord("workshop");
      const granted = rec?.handle ? await F.hasRoot("workshop") : false;
      state.root = { granted, name: rec?.name || "" };
      state.sub = rec?.handle ? await F.effectiveSubdir("workshop") : "图片工坊";
    } catch (_) { state.root = { granted: false, name: "" }; }
    const chip = $("#rootChip");
    const txt = $("#rootChipText");
    if (state.root.granted) {
      chip.className = "root-chip is-ok";
      const tail = state.sub ? `\\${state.sub}\\出图\\…` : "\\出图\\…";
      txt.textContent = `存储根「${state.root.name || "已授权"}」${tail}`;
      chip.title = "结果图与记录落本目录；换根请到 设置→常用";
    } else {
      chip.className = "root-chip is-warn";
      txt.textContent = "存储根未授权 · 结果仅页内预览/下载（去 设置→常用 授权「图片工坊」）";
      chip.title = "在 设置 → 常用 → 图片工坊存储目录 完成一次授权";
    }
  }

  async function refreshBackends() {
    const I = IMG();
    try { state.wfTpls = await I.wfTemplates(); } catch (_) { state.wfTpls = []; }
    state.tplsLoaded = true;
    const cfg = I.comfyConfig();
    state.comfy.ready = !!cfg.ready;
    state.comfy.missing = cfg.missing || [];
    // listed＝本轮列表确实读成。ready 在 await 前置真、期间 line「工作流读取中…」的 render()
    // 会带空列表跑失效判定——裸路径选择会被误清回落 workflows[0]（＝「刷新变默认」根因），失效判定一律以 listed 为门。
    state.comfy.listed = false;
    if (!cfg.ready) { state.comfy.workflows = []; }
    else {
      state.comfy.loading = true;
      render();
      try { state.comfy.workflows = await I.comfyImageWorkflows(cfg.profile); state.comfy.listed = true; }
      catch (error) { state.comfy.workflows = []; toast(`读取工作流失败：${error?.message || error}`, true); }
      state.comfy.loading = false;
    }
    try {
      state.api.transits = I.imageTransits();
      const active = state.api.transits.find((t) => t.active) || state.api.transits[0] || null;
      state.api.profileId = active ? active.id : "";
    } catch (_) { state.api.transits = []; }
    // 卡上的失效选择回落：工作流被取消勾选→清空；中转被删→回落 active（判定口径唯一在 __MS_WF_SELECT__）
    const SEL = window.__MS_WF_SELECT__;
    const rawPaths = new Set(state.comfy.workflows.map((w) => w.path));
    for (const c of state.cards) {
      // 模板卡（wfSel=tpl:…）失效判定走模板本身，不比对勾选清单；模板被删→清回落
      if (SEL && c.wfSel && SEL.isInvalid(c.wfSel, { templates: state.wfTpls, tplLoaded: state.tplsLoaded, rawPaths, rawLoaded: state.comfy.listed })) {
        c.wfSel = ""; c.workflowPath = "";
      }
      // 模板卡 path 现解：模板页改了模式指向 → 老卡跟新文件，不让卡上旧 path 继续跑错流
      if (SEL && c.wfSel && c.backend === "comfy") {
        const r = SEL.resolveSelection(c.wfSel, state.wfTpls);
        if (r.path && r.path !== c.workflowPath) { c.workflowPath = r.path; c.offGroups = []; c.offSeeded = false; }
      }
      if (c.backend === "comfy" && c.workflowPath && !c.wfSel && state.comfy.listed &&
          !state.comfy.workflows.some((w) => w.path === c.workflowPath)) c.workflowPath = "";
      if (!c.workflowPath && c.backend === "comfy" && state.comfy.workflows.length) c.workflowPath = state.comfy.workflows[0].path;
      if (c.backend === "api" && c.profileId && !state.api.transits.some((t) => t.id === c.profileId)) c.profileId = "";
      if (!c.profileId && c.backend === "api") c.profileId = state.api.profileId;
    }
    saveIndex();
    render();
  }

  /* ===== 主题行（搜索框常驻，只重建药丸，切主题不清搜索词） ===== */
  function renderTopics() {
    const topics = D().topicsOf(state.cards);
    topicPills.replaceChildren();
    const mk = (key, label) => {
      const n = key === "__all__" ? state.cards.length
        : key === "__none__" ? state.cards.filter((c) => !c.topic).length
        : state.cards.filter((c) => c.topic === label).length;
      const btn = el("button", "topic-pill" + (state.topic === key ? " is-active" : ""));
      btn.type = "button";
      btn.append(label);
      btn.appendChild(el("span", "pill-n", String(n)));
      btn.addEventListener("click", () => { state.topic = key; render(); });
      return btn;
    };
    topicPills.appendChild(mk("__all__", "全部"));
    topics.forEach((t) => topicPills.appendChild(mk(t, t)));
    if (state.cards.some((c) => !c.topic)) topicPills.appendChild(mk("__none__", D().UNCLASSIFIED));
  }
  $("#searchInput").addEventListener("input", (e) => { state.search = e.target.value; render(); });
  let moreTimer = 0; // 窄化窗口会改变每行缩略数 → 重算行数
  window.addEventListener("resize", () => { clearTimeout(moreTimer); moreTimer = setTimeout(updateMoreChips, 200); });

  /* ===== 网格渲染（整块重建＋存/回填 scrollTop，同 story 口径；单卡局部刷新走 patchCard） ===== */
  function render() {
    const keep = document.scrollingElement.scrollTop;
    renderTopics();
    const list = D().sortCards(D().filterCards(state.cards, state.topic).filter((c) => D().matchSearch(c, state.search)));
    body.replaceChildren();
    const grid = el("div", "ws-grid grid-" + state.size);
    const q = state.search.trim();
    if (!list.length) {
      const empty = el("div", "ws-empty");
      empty.appendChild(svgIcon(q ? "s-icon-search" : "s-icon-image"));
      empty.appendChild(el("strong", null, q ? `没有标题含「${q}」的卡片` : (state.cards.length ? "该主题下还没有卡片" : "还没有任务卡")));
      empty.appendChild(el("p", null, q ? "换个关键词，或清空搜索框看全部。" : (state.cards.length ? "换个主题看看，或点右上 ＋ 新建。" : "点右上 ＋ 新建第一张：写提示词、传参考图、选后端，每点一次生成出 1 张并自动存盘。")));
      grid.appendChild(empty);
    }
    list.forEach((card) => grid.appendChild(makeCard(card)));
    body.appendChild(grid);
    document.scrollingElement.scrollTop = keep;
    updateMoreChips();
  }
  function patchCard(card) {
    const node = body.querySelector(`[data-card="${CSS.escape(card.id)}"]`);
    if (!node) { render(); return; }
    const keep = document.scrollingElement.scrollTop;
    node.replaceWith(makeCard(card));
    document.scrollingElement.scrollTop = keep;
    updateMoreChips();
  }

  /* ===== 单卡 DOM ===== */
  const STATUS_TEXT = () => D().STATUS_TEXT;
  const expandedCards = new Set(); // 本次会话内展开过结果区的卡
  // 插入 DOM 后按 offsetTop 实际行数折叠：超过 2 行只留 9 图＋同尺寸「+N」占位格＋底部「展开全部」条；展开后不再提供收起
  function updateMoreChips() {
    body.querySelectorAll(".pc-results").forEach((res) => {
      const card = state.cards.find((c) => c.id === res.dataset.card);
      if (!card) return;
      res.querySelector(".res-more")?.remove();
      res.querySelector(".res-more-bar")?.remove();
      const cells = [...res.children].filter((n) => n.classList.contains("res-thumb"));
      const add = res.querySelector(".res-add");
      cells.forEach((n) => n.style.removeProperty("display")); // 先全部可见再量行
      const tops = [...new Set(cells.map((n) => n.offsetTop))].sort((a, b) => a - b);
      if (tops.length <= 2) { if (add) add.style.removeProperty("display"); return; } // 不足 2 行无需折叠
      if (expandedCards.has(card.id)) return; // 展开过就保持全显（无收起）
      const cut = tops[2];
      let hidden = 0;
      let lastShown = null;
      cells.forEach((n) => { if (n.offsetTop >= cut) { n.style.display = "none"; hidden++; } else lastShown = n; });
      if (lastShown) { lastShown.style.display = "none"; hidden++; } // 末位槽留给占位格
      if (add) add.style.display = "none";
      const expand = () => { expandedCards.add(card.id); patchCard(card); };
      const chip = el("button", "res-more", `+${hidden}`);
      chip.type = "button";
      chip.title = `还有 ${hidden} 张 · 展开全部`;
      chip.addEventListener("click", (e) => { e.stopPropagation(); expand(); });
      res.appendChild(chip);
      const bar = el("button", "res-more-bar", `还有 ${hidden} 张 · 展开全部`);
      bar.type = "button";
      bar.addEventListener("click", (e) => { e.stopPropagation(); expand(); });
      res.appendChild(bar);
    });
  }
  function makeCard(card) {
    const root = el("div", `ws-card is-${card.status}` + (card.backend === "comfy" && (card.status === "running" || card.status === "queued") ? " is-running" : ""));
    root.dataset.card = card.id;

    // 头：状态点 + 标题 + 徽标 + 删除
    const top = el("div", "pc-top");
    top.appendChild(el("span", "status-dot"));
    const title = el("input", "pc-title");
    title.type = "text";
    title.value = card.title || "";
    title.placeholder = "卡片标题（留空自动取提示词首行）";
    title.addEventListener("change", () => { card.title = title.value.trim(); touch(card); });
    top.appendChild(title);
    const done = D().countDone(card);
    const total = D().countTotal(card);
    const badge = el("span", "pc-badge" + (card.status === "failed" || card.status === "stopped" ? " is-warn" : (card.status === "running" || card.status === "queued" ? " is-live" : "")),
      STATUS_TEXT()[card.status] + (total ? ` ${done}/${total}` : ""));
    top.appendChild(badge);
    const del = el("button", "pc-del");
    del.type = "button";
    del.title = "删除卡片";
    del.appendChild(svgIcon("s-icon-trash"));
    del.addEventListener("click", stop(() => removeCard(card)));
    top.appendChild(del);
    root.appendChild(top);

    // 提示词：卡上只留按钮（点开弹层编辑），按钮内显首行预览
    const pBtn = el("button", "pc-promptbtn");
    pBtn.type = "button";
    pBtn.title = "编辑提示词（弹层可插参考图文件名）";
    pBtn.appendChild(el("span", "pb-label", "提示词"));
    const cur = String(card.prompt || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
    pBtn.appendChild(el("span", "pb-text" + (cur ? "" : " is-empty"), cur || "写提示词…"));
    pBtn.appendChild(svgIcon("s-icon-expand"));
    pBtn.addEventListener("click", stop(() => openPromptModal(card)));
    root.appendChild(pBtn);

    // 参考图
    const refs = el("div", "pc-refs");
    (card.refs || []).forEach((ref, i) => {
      const thumb = el("div", "ref-thumb" + (ref.blob ? "" : " is-missing"));
      if (ref.blob && !ref.url) ref.url = URL.createObjectURL(ref.blob);
      if (ref.url) { const im = el("img"); im.src = ref.url; im.alt = ref.name || ""; thumb.appendChild(im); }
      else thumb.appendChild(el("span", null, "重传"));
      thumb.title = ref.name || "参考图";
      const x = el("button", "ref-x");
      x.type = "button";
      x.appendChild(svgIcon("s-icon-close"));
      x.addEventListener("click", stop(() => { const [gone] = card.refs.splice(i, 1); if (gone) refBlobDelete(gone.rid); touch(card); patchCard(card); }));
      thumb.appendChild(x);
      thumb.addEventListener("click", stop(() => openView(ref, "参考图")));
      refs.appendChild(thumb);
    });
    const addBtn = el("button", "ref-add");
    addBtn.type = "button";
    addBtn.title = "添加参考图（本地 / 姿势库）";
    addBtn.appendChild(svgIcon("s-icon-plus"));
    addBtn.disabled = (card.refs || []).length >= D().MAX_REFS;
    addBtn.addEventListener("click", stop(() => openRefModal(card)));
    refs.appendChild(addBtn);
    // API 后端按模型族限喂参考图（gpt/banana 分流，见 story-img refCapFor）。选了模型就常驻提示上限（别等超了才冒出来＝忘了这回事），
    // 金＝只报上限，红＝已超、后几张不喂。模型空＝走中转默认、族未知，不猜上限。模型下拉切换原地刷新（mSel 不 patchCard，否则丢焦点）。
    let syncRefCap = null;
    if (card.backend === "api") {
      let refCapHint = null;
      syncRefCap = () => {
        if (refCapHint) { refCapHint.remove(); refCapHint = null; }
        if (!card.model) return;
        const cap = IMG().refCapFor(IMG().familyOf(card.model));
        const n = (card.refs || []).length;
        refCapHint = n > cap
          ? el("span", "refs-off is-over", `API 后端最多喂前 ${cap} 张，已选 ${n} 张，后 ${n - cap} 张不生效`)
          : el("span", "refs-off", `API 后端最多喂 ${cap} 张${n ? `（已选 ${n}）` : ""}`);
        refs.appendChild(refCapHint);
      };
      syncRefCap();
    }
    root.appendChild(refs);

    // 选项行
    const opts = el("div", "pc-opts");
    const topic = el("input", "pc-topic-input");
    topic.type = "text"; topic.value = card.topic || ""; topic.placeholder = "主题（可空）";
    topic.setAttribute("list", "ws-topic-datalist");
    topic.style.cssText = "font:inherit;font-size:12.5px;border:1px solid var(--border);border-radius:8px;background:var(--surface);padding:5px 8px;width:110px";
    topic.addEventListener("change", () => { card.topic = D().safeTopic(topic.value); touch(card); renderTopics(); });
    opts.appendChild(topic);

    const backendSel = el("select");
    [["comfy", "ComfyUI"], ["api", "图片 API"]].forEach(([v, t]) => {
      const op = el("option", null, t); op.value = v; if (card.backend === v) op.selected = true; backendSel.appendChild(op);
    });
    backendSel.addEventListener("change", () => {
      card.backend = backendSel.value;
      if (card.backend === "comfy" && !card.workflowPath && state.comfy.workflows.length) card.workflowPath = state.comfy.workflows[0].path;
      if (card.backend === "api" && !card.profileId) card.profileId = state.api.profileId;
      touch(card); patchCard(card);
    });
    opts.appendChild(backendSel);

    if (card.backend === "comfy") {
      const SEL = window.__MS_WF_SELECT__;
      const wfSel = el("select");
      const ph = el("option", null, state.comfy.loading ? "工作流读取中…" : (state.comfy.ready ? (state.comfy.workflows.length || state.wfTpls.length ? "选择工作流…" : "没有已勾选的出图工作流") : "ComfyUI 未就绪"));
      ph.value = ""; wfSel.appendChild(ph);
      // 列表数据（kind 过滤/补显）唯一在公共层；工坊只列 image 类模板
      const items = SEL
        ? SEL.buildItems({ kind: "image", templates: state.wfTpls, raws: state.comfy.workflows, saved: card.wfSel, savedFirst: false, keepBare: true })
        : state.comfy.workflows.map((w) => ({ value: w.path, label: w.name, title: w.path, group: "原始工作流", badge: "" })); // 公共层没载上＝只列原始，保底可用
      let ogCur = null;
      items.forEach((it) => {
        if (!ogCur || ogCur.label !== it.group) { ogCur = el("optgroup"); ogCur.label = it.group; wfSel.appendChild(ogCur); }
        const op = el("option", null, it.label); op.value = it.value; op.title = it.title || "";
        ogCur.appendChild(op);
      });
      wfSel.value = card.wfSel || card.workflowPath || "";
      // 失效判定只在「数据载成后确实解析不出」才清（boot 首渲染早于加载，防误清丢选择）
      if (SEL && SEL.isInvalid(card.wfSel, { templates: state.wfTpls, tplLoaded: state.tplsLoaded, rawPaths: new Set(state.comfy.workflows.map((w) => w.path)), rawLoaded: state.comfy.listed })) {
        card.wfSel = ""; card.workflowPath = ""; touch(card);
        wfSel.value = "";
      }
      wfSel.disabled = !state.comfy.ready;
      wfSel.addEventListener("change", () => {
        card.wfSel = wfSel.value;
        const r = SEL ? SEL.resolveSelection(wfSel.value, state.wfTpls) : { hit: null, path: wfSel.value, auth: null };
        card.workflowPath = r.path;
        card.edits = {}; card.offGroups = []; card.offSeeded = false;
        if (r.auth != null) card.auth = r.auth; // 模板设了 auth＝选入即生效（offGroups 待播种点物化）
        adoptWfState(card); // 新 path 有全局记录＝继承（同流各卡一致），没有＝以卡空值建档
        touch(card); patchCard(card);
      });
      opts.appendChild(wfSel);
      // 全局开关（非按卡）：图落盘成功后删 ComfyUI 输出目录原件，防双份·不可还原
      const toLabel = el("label", "opt-label ws-takeover");
      toLabel.title = "开：图片成功存进存储根后，直接删除 ComfyUI 输出目录里的原文件（已存一份，不留双份；不可还原，只对本机 ComfyUI 生效）。关：两边都留。";
      const toChk = el("input"); toChk.type = "checkbox"; toChk.checked = comfyTakeover;
      toChk.addEventListener("change", () => {
        comfyTakeover = toChk.checked;
        try { localStorage.setItem(TAKEOVER_KEY, comfyTakeover ? "1" : "0"); } catch (_) {}
      });
      toLabel.append(toChk, document.createTextNode("存后删除原文件"));
      opts.appendChild(toLabel);
      if (!state.comfy.ready) opts.appendChild(el("span", "opt-label", state.comfy.missing[0] || "ComfyUI 未就绪"));
    } else {
      const tSel = el("select");
      const tph = el("option", null, state.api.transits.length ? "选择中转…" : "未配置图片 API"); tph.value = ""; tSel.appendChild(tph);
      state.api.transits.forEach((t) => {
        const op = el("option", null, t.name || t.host); op.value = t.id;
        if ((card.profileId || state.api.profileId) === t.id) op.selected = true;
        tSel.appendChild(op);
      });
      tSel.addEventListener("change", () => { card.profileId = tSel.value; card.model = ""; touch(card); patchCard(card); });
      opts.appendChild(tSel);
      const transit = state.api.transits.find((t) => t.id === (card.profileId || state.api.profileId)) || null;
      const I = IMG();
      // 模型项追加「（单价 · 分辨率）」——与 story 确认台同口径（价目/规格表在 story-img，未命中显裸名不猜价）。
      const modelLabel = (m) => {
        let suffix = "";
        try { suffix = I?.priceSpecLabel?.(transit?.base || "", m) || ""; } catch (_) {}
        return m + suffix;
      };
      const mSel = el("select");
      const mph = el("option", null, "默认模型"); mph.value = ""; mSel.appendChild(mph);
      ((transit && transit.models) || []).forEach((m) => {
        const op = el("option", null, modelLabel(m)); op.value = m; if (card.model === m) op.selected = true; mSel.appendChild(op);
      });
      mSel.addEventListener("change", () => { card.model = mSel.value; touch(card); syncRefCap && syncRefCap(); });
      opts.appendChild(mSel);
      const rSel = el("select");
      RATIO_OPTIONS.forEach((r) => { const op = el("option", null, r); op.value = r; if ((card.ratio || "auto") === r) op.selected = true; rSel.appendChild(op); });
      rSel.addEventListener("change", () => { card.ratio = rSel.value; touch(card); });
      opts.appendChild(rSel);
      const sSel = el("select");
      RES_OPTIONS.forEach((r) => { const op = el("option", null, r); op.value = r; if ((card.imageSize || "1K") === r) op.selected = true; sSel.appendChild(op); });
      sSel.addEventListener("change", () => { card.imageSize = sSel.value; touch(card); });
      opts.appendChild(sSel);
    }

    // ComfyUI 参数弹窗入口：只放在选项行，点击弹窗，不改卡片布局
    if (card.backend === "comfy" && card.workflowPath) {
      const paramBtn = el("button", "btn-ghost", "参数");
      paramBtn.type = "button";
      paramBtn.style.cssText = "padding:5px 12px;font-size:12.5px";
      paramBtn.addEventListener("click", stop(() => openParamsModal(card)));
      opts.appendChild(paramBtn);
    }
    root.appendChild(opts);

    // 动作行
    const acts = el("div", "pc-actions");
    const isLive = card.status === "running" || card.status === "queued";
    const gen = el("button", "btn-gen");
    gen.type = "button";
    gen.textContent = card.status === "draft" ? "生成" : card.status === "done" ? "再生成一张" : "重试";
    if (isLive) { gen.disabled = true; gen.textContent = "生成中…"; }
    else if (card.backend === "comfy" && !state.comfy.ready) { gen.disabled = true; gen.title = (state.comfy.missing[0] || "ComfyUI 未就绪"); }
    else if (card.backend === "comfy" && !card.workflowPath) { gen.disabled = true; gen.title = "先选一个出图工作流"; }
    else if (card.backend === "api" && !state.api.transits.length) { gen.disabled = true; gen.title = "先到 设置→API设置 添加图片中转"; }
    gen.addEventListener("click", stop(() => runCard(card)));
    acts.appendChild(gen);
    if (isLive) {
      const stopBtn = el("button", "btn-ghost", "停止");
      stopBtn.type = "button";
      stopBtn.addEventListener("click", stop(() => requestStopCard(card)));
      acts.appendChild(stopBtn);
      const stage = el("span", "pc-stage", card.stageNote || "排队中…");
      acts.appendChild(stage);
    }
    root.appendChild(acts);
    if (card.error && !isLive) root.appendChild(el("p", "pc-err", card.error));

    // 结果缩略（默认只露 2 行，超出走「展开全部」胶囊，见 updateMoreChips）；末尾＝手动挂的本地素材格＋「＋」添加格。
    // 无结果也要建这一排，draft 卡才有「＋」入口（原来 gate 掉整排＝手动素材无处可加、也就无从预览）。
    const extras = card.extras || [];
    {
      const res = el("div", "pc-results");
      res.dataset.card = card.id;
      card.images.forEach((im, i) => {
        const cell = el("div", "res-thumb " + (im.status === "done" ? "" : im.status === "failed" ? "is-failed" : "is-pending"));
        cell.title = [im.file, im.error, im.prompt && "当次提示词：" + im.prompt.split(/\r?\n/)[0]].filter(Boolean).join(" — ") || STATUS_TEXT()[card.status];
        if (im.status === "done") {
          if (!im.url) loadDiskUrl(card, i).then((url) => { if (url) { const x = el("img"); x.src = url; cell.replaceChildren(x); } });
          else { const x = el("img"); x.src = im.url; cell.appendChild(x); }
        } else if (im.status === "failed") cell.appendChild(svgIcon("s-icon-warn"));
        else cell.appendChild(el("span", null, "…"));
        if (im.status !== "pending" && !isLive) {
          const rx = el("button", "res-x");
          rx.type = "button"; rx.title = im.status === "done" ? "移入回收站（.trash，可复原）" : "删除这个失败记录";
          rx.appendChild(svgIcon("s-icon-close"));
          rx.addEventListener("click", stop(() => removeImageSlot(card, i)));
          cell.appendChild(rx);
        }
        cell.addEventListener("click", () => openDetail(card));
        res.appendChild(cell);
      });
      extras.forEach((ex, i) => {
        const cell = el("div", "res-thumb is-extra" + (ex.blob ? "" : " is-missing"));
        if (ex.blob && !ex.url) ex.url = URL.createObjectURL(ex.blob);
        if (ex.url) { const im2 = el("img"); im2.src = ex.url; im2.alt = ex.name || ""; cell.appendChild(im2); }
        else cell.appendChild(el("span", null, "重传"));
        cell.title = (ex.name || "本地素材") + "（手动添加，仅展示，不参与生成）";
        const rx = el("button", "res-x");
        rx.type = "button"; rx.title = "移除该素材";
        rx.appendChild(svgIcon("s-icon-close"));
        rx.addEventListener("click", stop(() => { const [gone] = card.extras.splice(i, 1); if (gone) refBlobDelete(gone.rid); touch(card); patchCard(card); }));
        cell.appendChild(rx);
        cell.addEventListener("click", stop(() => openView(ex, "本地素材")));
        res.appendChild(cell);
      });
      const addEx = el("button", "res-add");
      addEx.type = "button";
      addEx.title = "添加本地素材（只显示在卡上，不参与生成）";
      addEx.appendChild(svgIcon("s-icon-plus"));
      addEx.addEventListener("click", stop(() => { extraTargetCard = card; $("#extraFileInput").click(); }));
      res.appendChild(addEx);
      root.appendChild(res);
    }
    return root;
  }
  async function removeImageSlot(card, i) {
    const im = card.images[i];
    // 已落盘的 done 槽：叉＝把文件挪进 .trash（软删，可复原；挪不成不拦移记录）
    if (im && im.status === "done" && im.file && state.root.granted) {
      const ok = await askConfirm("删除图片", `把「${im.file}」移进回收站（${TRASH_NAME}/）？文件不硬删，可复原。`, "移入回收站");
      if (!ok) return;
      try { await moveToTrash(diskRel(card, im.file), im.file); }
      catch (error) { if (error?.name !== "NotFoundError") toast(`移入回收站失败（记录仍移除）：${error?.message || error}`, true); }
      if (card.images.some((x) => x !== im && x.status === "done")) writeRecord(card).catch(() => {}); // 记录.md 同步剩余文件清单
    }
    card.images.splice(i, 1);
    if (!card.images.length && (card.status === "failed" || card.status === "stopped")) { card.status = "draft"; card.error = ""; }
    touch(card); patchCard(card);
  }

  /* ===== ComfyUI 工作流参数弹层 ===== */
  const paramsModal = $("#paramsModal");
  let paramsCard = null;
  function openParamsModal(card) {
    paramsCard = card;
    $("#paramsTitle").textContent = "工作流参数 · " + (card.title || D().autoTitle(card.prompt));
    const host = $("#paramsBody");
    host.replaceChildren(el("span", "opt-label", "参数读取中…"));
    paramsModal.hidden = false;
    void loadParamsInto(card, host);
  }
  $("#paramsClose").addEventListener("click", () => { paramsModal.hidden = true; paramsCard = null; });
  $("#paramsClear").addEventListener("click", () => { // 同导演台「清除覆写」：只回参数默认，分组开关不动
    const card = paramsCard;
    if (!card) return;
    card.edits = {};
    touch(card); writeWfState(card);
    const host = $("#paramsBody");
    host.replaceChildren();
    void loadParamsInto(card, host);
    toast("已清除该工作流的参数覆写（同流各卡生效）");
  });
  async function loadParamsInto(card, host) {
    const I = IMG();
    try {
      const hit = I.wfTplResolve(state.wfTpls, card.wfSel || "");
      // 模板卡 path 现解：模板页改模式指向后，参数层也看新文件
      if (hit && hit.path && card.workflowPath !== hit.path) { card.workflowPath = hit.path; card.offGroups = []; card.offSeeded = false; touch(card); patchCard(card); }
      if (adoptWfState(card)) touch(card); // 吃该流的全局分组/覆写记录（数字人 offgroups/wfparams 同口径）
      let groups = [], seed = null;
      try {
        const g = await I.comfyWorkflowGroups(card.workflowPath);
        groups = g.groups || []; seed = Array.isArray(g.seed) ? g.seed : null;
      } catch (_) { groups = []; seed = null; }
      // 首次开层先播种关组清单（导演台 resolveOffGroups 同口径）：空 offGroups convert 会把已静音组错误救活。
      // 模板命中＝按白名单 def 播种（非白名单组仍听文件）；仅成功取到分组才置 offSeeded，取不到留待下次（含生成路径）重试。
      if (!card.offSeeded && seed) { card.offGroups = hit ? I.wfTplSeedOff(hit.mode, groups, seed) : seed.slice(); card.offSeeded = true; touch(card); writeWfState(card); }
      // 模板命中＝活口径：白名单组听卡记录，未勾组回落文件旁路态（旧脏记录自动接管）
      if (hit && seed) {
        const eff = I.wfTplEffectiveOff(hit.mode, groups, seed, card.offGroups || []);
        if (JSON.stringify(eff) !== JSON.stringify(card.offGroups || [])) { card.offGroups = eff; touch(card); writeWfState(card); }
      }
      const all = await I.comfyWorkflowFields(card.workflowPath, card.offGroups || []);
      // 白名单收窄（配了才显示）：fields 空＝一项不露，同数字人口径
      const { list: fieldsList, missing } = hit ? I.wfTplFilterFields(all, hit.mode.fields) : { list: all, missing: [] };
      paintParams(card, host, hit ? I.wfTplVisibleGroups(hit.mode, groups) : groups, seed, fieldsList, missing, hit);
    } catch (error) {
      host.replaceChildren();
      host.appendChild(el("span", "pc-err", `参数读取失败：${error?.message || error}`));
    }
  }

  // 常用参数置顶：按工作流全局共享（导演台 paramsKey:pins 同口径，不随卡走）
  const WPINS_KEY = "manshiguang:workshop:wf-pins";

  // 分组开关 + 参数覆写：按工作流 path 全局共享（数字人 offgroups/wfparams 同口径）——同流各卡与新卡都继承，
  // 卡上字段只是渲染快照；首次接触某流时把卡现值立为全局基线（老数据不丢）。
  const WSTATE_KEY = "manshiguang:workshop:wf-state";
  function readWfState(path) {
    if (!path) return null;
    try {
      const m = JSON.parse(localStorage.getItem(WSTATE_KEY) || "{}");
      const e = m && m[path];
      return e && typeof e === "object" ? e : null;
    } catch (_) { return null; }
  }
  function writeWfState(card) {
    if (!card.workflowPath) return;
    try {
      const m = JSON.parse(localStorage.getItem(WSTATE_KEY) || "{}");
      m[card.workflowPath] = {
        offGroups: (card.offGroups || []).slice(), seeded: !!card.offSeeded,
        edits: JSON.parse(JSON.stringify(card.edits || {})),
      };
      localStorage.setItem(WSTATE_KEY, JSON.stringify(m));
    } catch (_) {}
  }
  function adoptWfState(card) { // 有全局记录＝吃它；没有＝以卡现值建档
    const st = readWfState(card.workflowPath);
    if (!st) { writeWfState(card); return false; }
    card.offGroups = Array.isArray(st.offGroups) ? st.offGroups.slice() : [];
    card.offSeeded = !!st.seeded;
    card.edits = st.edits && typeof st.edits === "object" ? st.edits : {};
    return true;
  }
  function readWfPins() {
    try { const o = JSON.parse(localStorage.getItem(WPINS_KEY) || "{}"); return o && typeof o === "object" ? o : {}; } catch (_) { return {}; }
  }
  function setWfPins(path, list) {
    const m = readWfPins(); m[path] = list;
    try { localStorage.setItem(WPINS_KEY, JSON.stringify(m)); } catch (_) {}
  }

  // 纯重绘（不重取字段）：置顶/改值/调序只走这里；分组开关改字段集才走 loadParamsInto
  // groups 已按模板白名单过滤（hit 非空时）；重置＝回「模板 def ∪ 文件原样」而非裸 seed
  function paintParams(card, host, groups, seed, fieldsList, missing, hit) {
    const prevAll = host.querySelector(".wp-all");
    const prevPins = host.querySelector(".wp-pins");
    const allOpen = prevAll ? prevAll.open : false; // 全部参数默认折叠
    const justPin = host.dataset.justPin === "1";
    const pinsOpen = justPin || (prevPins ? prevPins.open : true); // 常用默认展开；新置顶必展开；否则记住上次折叠态
    const repaint = () => paintParams(card, host, groups, seed, fieldsList, missing, hit);
    const backOff = () => (hit ? IMG().wfTplSeedOff(hit.mode, groups, seed) : (Array.isArray(seed) ? seed.slice() : []));
    host.replaceChildren();
    if (missing && missing.length) {
      host.appendChild(el("p", "opt-label", `白名单里 ${missing.length} 项当前不可见：${missing.join("、")}（多为所在分组已关闭或工作流已改）`));
    }
    if (groups.length) {
      const row = el("div", "ws-groups");
      row.appendChild(el("span", "opt-label", "分组开关（关掉的组不参与生成）"));
      const pills = el("div", "ws-group-pills");
      groups.forEach((name) => {
        const on = !card.offGroups.includes(name);
        const b = el("button", "ws-group" + (on ? "" : " is-off"));
        b.type = "button";
        b.textContent = (on ? "启用 " : "关闭 ") + name; // 组名来自文件＝不可信，textContent 不 innerHTML
        b.title = on ? "点击关闭该分组（组内节点本次生成不执行）" : "点击重新启用该分组";
        b.addEventListener("click", () => {
          const i = card.offGroups.indexOf(name);
          if (i >= 0) card.offGroups.splice(i, 1); else card.offGroups.push(name);
          touch(card); writeWfState(card);
          void loadParamsInto(card, host); // 字段集随开关变化，重取
        });
        pills.appendChild(b);
      });
      const rst = el("button", "ws-group ws-group-reset", "重置");
      rst.type = "button";
      rst.title = hit ? "恢复模板默认 + 工作流文件自带态" : "恢复该工作流文件自带的分组启用/旁路状态";
      rst.addEventListener("click", () => {
        card.offGroups = backOff();
        touch(card); writeWfState(card);
        void loadParamsInto(card, host);
      });
      pills.appendChild(rst);
      row.appendChild(pills);
      host.appendChild(row);
    }
    // 素材为准行（配了才显示）：模板命中且未收进＝不显（生成走默认开，播种点已强制）；裸工作流照旧
    if (!hit || (IMG().wfTplAuthDef(hit.mode) != null)) {
      const auth = el("label", "ws-auth");
      auth.title = "开：清掉工作流自带的多余图片节点与烧死的文本模板，只认本次实际传入的参考图/提示词。关：完全按工作流原样生成。";
      const chk = document.createElement("input");
      chk.type = "checkbox"; chk.checked = card.auth !== false;
      chk.addEventListener("change", () => { card.auth = chk.checked; touch(card); });
      auth.append(chk, el("span", null, "以传入素材为准"), el("span", "opt-label", "清理工作流自带媒体/文本模板"));
      host.appendChild(auth);
    }
    if (!fieldsList.length) {
      host.appendChild(el("span", "opt-label", hit ? "模板参数白名单未选项：面板不露参数，生成按工作流原值（去模板页 ☆ 收进要改的项）" : (card.offGroups.length ? `已关 ${card.offGroups.length} 组` : "该工作流没有可覆写的参数")));
      return;
    }
    host.appendChild(el("div", "wp-note", `共 ${fieldsList.length} 项（清空即工作流原值）` + (card.offGroups.length ? `，已关 ${card.offGroups.length} 组` : "")));
    // 覆写落卡：空值＝删覆写回落工作流原值（导演台 setVal 同口径）
    const commit = (f, val) => {
      card.edits[f.nodeId] = Object.assign({}, card.edits[f.nodeId]);
      if (val === "" || val == null) delete card.edits[f.nodeId][f.key];
      else card.edits[f.nodeId][f.key] = val;
      touch(card); writeWfState(card);
    };
    const savedVal = (f) => (card.edits[f.nodeId] && f.key in card.edits[f.nodeId] ? card.edits[f.nodeId][f.key] : f.value);
    function control(f) {
      const box = el("div", "wp-param");
      const v = savedVal(f);
      if (f.kind === "combo" && f.options) {
        const sel = el("select", "wp-input");
        f.options.forEach((o) => { const op = el("option"); op.value = String(o); op.textContent = String(o); sel.appendChild(op); });
        sel.value = String(v);
        sel.addEventListener("change", () => commit(f, sel.value));
        box.appendChild(sel);
      } else if (f.kind === "range") {
        const rng = el("input", "wp-rng"); rng.type = "range";
        const num = el("input", "wp-input wp-num"); num.type = "number"; num.step = "any";
        if (f.min != null) { rng.min = String(f.min); num.min = String(f.min); }
        if (f.max != null) { rng.max = String(f.max); num.max = String(f.max); }
        if (f.step != null) rng.step = String(f.step);
        rng.value = String(v); num.value = String(v);
        rng.addEventListener("input", () => { num.value = rng.value; });
        rng.addEventListener("change", () => commit(f, Number(rng.value)));
        num.addEventListener("change", () => commit(f, num.value === "" ? "" : Number(num.value)));
        box.append(rng, num);
      } else if (f.kind === "bool") {
        const c2 = document.createElement("input"); c2.type = "checkbox"; c2.className = "wp-check"; c2.checked = !!v;
        c2.addEventListener("change", () => commit(f, c2.checked));
        box.appendChild(c2);
      } else if (f.kind === "text") {
        const inp = el("input", "wp-input"); inp.type = "text"; inp.value = String(v ?? "");
        inp.addEventListener("change", () => commit(f, inp.value === "" ? "" : inp.value));
        box.appendChild(inp);
      } else {
        const num = el("input", "wp-input"); num.type = "number"; num.step = "any";
        if (f.min != null) num.min = String(f.min);
        if (f.max != null) num.max = String(f.max);
        num.value = v == null ? "" : String(v);
        num.addEventListener("change", () => commit(f, num.value === "" ? "" : Number(num.value)));
        box.appendChild(num);
        if (f.seed) {
          const rnd = el("button", "wp-rand", "随机");
          rnd.type = "button";
          rnd.addEventListener("click", () => {
            const nv = Math.floor(Math.random() * 2 ** 31);
            const inp2 = box.querySelector("input"); if (inp2) inp2.value = String(nv);
            commit(f, nv);
          });
          box.appendChild(rnd);
        }
      }
      return box;
    }
    const pinIds = (readWfPins()[card.workflowPath] || []).filter((id) => fieldsList.some((f) => f.id === id));
    const pinBtn = (f) => {
      const on = pinIds.includes(f.id);
      const b = el("button", "wp-pin" + (on ? " is-on" : ""));
      b.type = "button";
      b.append(el("span", null, on ? "★" : "☆"), el("span", null, on ? "已常用" : "设为常用"));
      b.title = on ? "从常用参数移除" : "置顶到常用参数";
      b.addEventListener("click", () => {
        const ids = (readWfPins()[card.workflowPath] || []).slice();
        const i = ids.indexOf(f.id);
        if (i >= 0) ids.splice(i, 1); else { ids.push(f.id); host.dataset.justPin = "1"; }
        setWfPins(card.workflowPath, ids);
        repaint();
      });
      return b;
    };
    const moveBtns = (f, i, n) => {
      const mk = (t, d) => {
        const b = el("button", "wp-move", t);
        b.type = "button"; b.disabled = d; b.title = t === "◀" ? "前移" : "后移";
        b.addEventListener("click", () => {
          const ids = pinIds.slice();
          const x = ids.indexOf(f.id), y = x + (t === "◀" ? -1 : 1);
          if (x < 0 || y < 0 || y >= ids.length) return;
          ids.splice(y, 0, ids.splice(x, 1)[0]);
          setWfPins(card.workflowPath, ids);
          host.dataset.justPin = "1";
          repaint();
        });
        return b;
      };
      return [mk("◀", i <= 0), mk("▶", i >= n - 1)];
    };
    const cell = (f, extra) => {
      const c = el("div", "wp-cell");
      const cap = el("div", "wp-cap");
      cap.appendChild(el("span", "wp-label", f.label)); // label 可能含组名/文件名＝不可信，textContent
      const act = el("span", "wp-cap-act");
      if (extra) extra.forEach((b) => act.appendChild(b));
      act.appendChild(pinBtn(f));
      cap.appendChild(act);
      c.append(cap, control(f));
      return c;
    };
    const pinned = pinIds.map((id) => fieldsList.find((f) => f.id === id)).filter(Boolean);
    if (pinned.length) {
      const dg = el("details", "wp-pins");
      dg.appendChild(el("summary", null, `常用参数（${pinned.length}）`));
      const row = el("div", "wp-row wp-row--pins");
      pinned.forEach((f, i) => row.appendChild(cell(f, moveBtns(f, i, pinned.length))));
      dg.appendChild(row);
      dg.open = pinsOpen;
      dg.addEventListener("toggle", () => { delete host.dataset.justPin; });
      host.appendChild(dg);
    } else {
      host.appendChild(el("div", "wp-hint", "在「全部参数」点 ☆，把常用参数置顶到这里。"));
    }
    const det = el("details", "wp-all");
    det.appendChild(el("summary", null, `全部参数（${fieldsList.length}）`));
    const body = el("div", "wp-row");
    fieldsList.forEach((f) => body.appendChild(cell(f, null)));
    det.appendChild(body);
    det.open = allOpen;
    host.appendChild(det);
  }

  /* ===== 参考图弹层：姿势库（内嵌 gallery 嵌入契约）/ 本地文件 ===== */
  const refModal = $("#refModal");
  const refFrame = $("#refFrame");
  const refLocal = $("#refLocal");
  function openRefModal(card) {
    refTargetCard = card;
    localPickFiles.forEach((it) => URL.revokeObjectURL(it.url));
    localPickFiles = [];
    renderLocalList();
    setRefSource("local");
    setRefTab("poses");
    refModal.hidden = false;
  }
  function setRefSource(src) {
    $("#refSource").querySelectorAll("button").forEach((b) => b.classList.toggle("is-active", b.dataset.src === src));
    refFrame.hidden = src !== "gallery";
    $("#refLibTabs").hidden = src !== "gallery";
    refLocal.hidden = src !== "local";
  }
  function setRefTab(tab) {
    $("#refLibTabs").querySelectorAll("button").forEach((b) => b.classList.toggle("is-active", b.dataset.tab === tab));
    refFrame.src = `../gallery/index.html?embed=1&host=workshop&tab=${encodeURIComponent(tab)}`;
  }
  $("#refSource").addEventListener("click", (e) => { const b = e.target.closest("[data-src]"); if (b) setRefSource(b.dataset.src); });
  $("#refLibTabs").addEventListener("click", (e) => { const b = e.target.closest("[data-tab]"); if (b) setRefTab(b.dataset.tab); });
  $("#refClose").addEventListener("click", () => { refModal.hidden = true; refTargetCard = null; });
  $("#refPickLocal").addEventListener("click", () => $("#refFileInput").click());
  $("#refFileInput").addEventListener("change", async () => {
    const files = Array.from($("#refFileInput").files || []);
    $("#refFileInput").value = "";
    for (const f of files) {
      if (!refTargetCard) return;
      if (!/^image\//.test(f.type)) { toast(`「${f.name}」不是图片`, true); continue; }
      if (f.size > MAX_REF_MB * 1024 * 1024) { toast(`「${f.name}」超过 ${MAX_REF_MB}MB`, true); continue; }
      if (!addRefToCard(refTargetCard, f, f.name)) continue;
      localPickFiles.push({ name: f.name, url: URL.createObjectURL(f) });
    }
    renderLocalList();
  });
  function renderLocalList() {
    const ul = $("#refLocalList");
    ul.replaceChildren();
    localPickFiles.forEach((it) => {
      const li = el("li");
      const th = document.createElement("img");
      th.className = "ref-local__thumb";
      th.src = it.url;
      th.alt = "";
      th.addEventListener("error", () => th.remove(), { once: true });
      const nm = el("span", "ref-local__name", it.name);
      nm.title = it.name;
      li.append(th, nm);
      ul.appendChild(li);
    });
  }
  function addRefToCard(card, blob, name) {
    card.refs = card.refs || [];
    if (card.refs.length >= D().MAX_REFS) { toast(`参考图最多 ${D().MAX_REFS} 张`, true); return false; }
    const rid = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    card.refs.push({ name, rid, blob, url: URL.createObjectURL(blob) });
    touch(card); patchCard(card);
    refBlobPut(rid, blob).catch(() => {});
    return true;
  }

  /* ===== 结果排「＋」挂本地素材（仅展示，不参与生成；blob 同参考图走 IndexedDB） ===== */
  let extraTargetCard = null;
  $("#extraFileInput").addEventListener("change", async () => {
    const files = Array.from($("#extraFileInput").files || []);
    $("#extraFileInput").value = "";
    const card = extraTargetCard;
    extraTargetCard = null;
    if (!card || !files.length) return;
    card.extras = card.extras || [];
    let added = 0;
    for (const f of files) {
      if (!/^image\//.test(f.type)) { toast(`「${f.name}」不是图片`, true); continue; }
      if (f.size > MAX_REF_MB * 1024 * 1024) { toast(`「${f.name}」超过 ${MAX_REF_MB}MB`, true); continue; }
      if (card.extras.length >= D().MAX_REFS) { toast(`手动素材最多 ${D().MAX_REFS} 张`, true); break; }
      const rid = `x${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
      card.extras.push({ name: f.name, rid, blob: f, url: URL.createObjectURL(f) });
      refBlobPut(rid, f).catch(() => {});
      added += 1;
    }
    if (added) { touch(card); patchCard(card); }
  });

  /* ===== 参考图 blob 持久化（IndexedDB；localStorage 存不了 blob，重开页不再要人肉重传） ===== */
  const REF_DB = "manshiguang-workshop-refs", REF_STORE = "blobs";
  let refDbPromise = null;
  function refDb() {
    if (refDbPromise) return refDbPromise;
    refDbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) { reject(new Error("浏览器不支持 IndexedDB")); return; }
      const req = indexedDB.open(REF_DB, 1);
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(REF_STORE)) req.result.createObjectStore(REF_STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("无法打开参考图数据库"));
    });
    return refDbPromise;
  }
  function refBlobPut(rid, blob) {
    return refDb().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(REF_STORE, "readwrite");
      tx.objectStore(REF_STORE).put(blob, rid);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("参考图存盘失败"));
    }));
  }
  function refBlobGet(rid) {
    return refDb().then((db) => new Promise((resolve, reject) => {
      const req = db.transaction(REF_STORE, "readonly").objectStore(REF_STORE).get(rid);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error || new Error("读取参考图失败"));
    }));
  }
  function refBlobDelete(rid) {
    if (!rid) return Promise.resolve();
    return refDb().then((db) => new Promise((resolve) => {
      const tx = db.transaction(REF_STORE, "readwrite");
      tx.objectStore(REF_STORE).delete(rid);
      tx.oncomplete = resolve; tx.onerror = resolve;
    })).catch(() => {});
  }
  // 删卡/删槽时顺带清 blob；整库孤儿清扫在 boot 回填后做（列表页不扫，防误删并发写入）
  function purgeCardRefs(card) {
    (card.refs || []).forEach((r) => refBlobDelete(r.rid));
    (card.extras || []).forEach((r) => refBlobDelete(r.rid));
  }
  async function sweepOrphanRefs() {
    try {
      const db = await refDb();
      const keys = await new Promise((resolve, reject) => {
        const req = db.transaction(REF_STORE, "readonly").objectStore(REF_STORE).getAllKeys();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
      const alive = new Set();
      state.cards.forEach((c) => {
        (c.refs || []).forEach((r) => { if (r.rid) alive.add(r.rid); });
        (c.extras || []).forEach((r) => { if (r.rid) alive.add(r.rid); });
      });
      await Promise.all(keys.filter((k) => !alive.has(k)).map((k) => refBlobDelete(k)));
    } catch (_) { /* 清扫失败不影响使用 */ }
  }
  // boot 回填：老数据无 rid（当时根本没存 blob）维持「重传」口径；新数据按 rid 取回 blob
  async function hydrateRefs() {
    const jobs = [];
    state.cards.forEach((card) => [...(card.refs || []), ...(card.extras || [])].forEach((ref) => {
      if (ref.blob || !ref.rid) return;
      jobs.push(refBlobGet(ref.rid).then((blob) => {
        if (!blob) return;
        ref.blob = blob;
        ref.url = URL.createObjectURL(blob);
      }).catch(() => {}));
    }));
    await Promise.all(jobs);
    render();
  }
  // gallery iframe（本帧的子帧）点卡 → asset-select；图 URL 同源可直读（local-assets 静态）
  window.addEventListener("message", async (event) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || data.source !== "manshiguang-asset-embed" || data.type !== "asset-select") return;
    const card = refTargetCard;
    if (!card || refModal.hidden) return;
    const asset = data.asset || {};
    const url = asset.originalUrl || asset.imageUrl || asset.thumbUrl;
    if (!url) { toast("这张素材没有可读取的图片地址", true); return; }
    try {
      const resp = await fetch(url, { mode: "same-origin" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      if (blob.size > MAX_REF_MB * 1024 * 1024) throw new Error("原图超过 10MB");
      const name = `${(asset.name || asset.id || "pose").replace(/[^\w一-龥.-]+/g, "_")}.png`;
      addRefToCard(card, new Blob([blob], { type: blob.type || "image/png" }), name);
      toast(`已加入参考图：${asset.name || name}`);
    } catch (error) {
      toast(`读取素材失败：${error?.message || error}`, true);
    }
  });

  /* ===== 生成编排 ===== */
  async function runCard(card) {
    const I = IMG();
    if (running.has(card.id)) return;
    const promptText = String(card.prompt || "").trim();
    if (!promptText) { toast("先写提示词", true); return; }
    if (card.backend === "comfy") {
      if (!state.comfy.ready) { toast(state.comfy.missing[0] || "ComfyUI 未就绪", true); return; }
      if (!card.workflowPath) { toast("先选择一个出图工作流", true); return; }
    } else if (!state.api.transits.length) { toast("还没有可用的图片 API 中转", true); return; }
    const refsReady = (card.refs || []).filter((r) => r.blob);
    if (card.backend === "comfy" && (card.refs || []).length && !refsReady.length) {
      toast("参考图只剩名字（页面重开过），请重传或先删掉失效槽", true); return;
    }
    // 一次生成＝新出一张并自动落盘（历史结果保留在卡内，不再有张数选择）。
    const oldImages = Array.isArray(card.images) ? card.images : [];
    const slot = oldImages.length;
    // 槽位快照当次提示词：换词再生成也查得到每张图用的旧词
    card.images = oldImages.concat([{ status: "pending", file: "", prompt: promptText }]);
    card.error = "";
    card.status = "queued";
    card.jobIds = [];
    touch(card); patchCard(card);
    const ctrl = new AbortController();
    running.set(card.id, { ctrl, jobIds: new Set() });
    startBeat();
    try {
      const i = slot;
      if (!ctrl.signal.aborted) {
        const segNo = String(i + 1);
        const jobId = await beginJob(card, segNo);
        running.get(card.id).jobIds.add(jobId);
        card.jobIds.push(jobId);
        card.stageNote = `第 ${i + 1} 张`;
        patchCard(card);
        try {
          const out = card.backend === "comfy"
            ? await genOneComfy(I, card, jobId, ctrl.signal)
            : { blob: await genOneApi(I, card, jobId, ctrl.signal) };
          const blob = out.blob;
          const mime = blob.type || "image/png";
          const ext = D().extFromMime(mime);
          const taken = card.images.map((x) => x.file).filter(Boolean);
          const name = D().nextImageName(taken, `img-${i + 1}`, ext);
          card.images[i] = { status: "done", file: name, blob, url: URL.createObjectURL(blob), mime, prompt: promptText, comfySource: out.comfySource || null };
          if (state.root.granted) { try { await writeResult(card, name, blob, mime, out.comfySource); } catch (error) { card.images[i].saved = false; card.error = `落盘失败：${error?.message || error}`; } }
          else card.images[i].saved = false;
          const J = JOBS();
          J.finish(jobId, { file: name, backend: card.backend === "comfy" ? "ComfyUI" : "图片API", wf: card.workflowPath || card.model || "" });
          patchCard(card);
        } catch (error) {
          const J = JOBS();
          if (error && error.name === "AbortError") { card.images[i] = { status: "stopped", file: "", prompt: promptText }; J.stopped(jobId, "已停止"); card.status = "stopped"; }
          else {
            card.images[i] = { status: "failed", file: "", error: error?.message || String(error), prompt: promptText };
            J.fail(jobId, error);
            card.error = error?.message || String(error);
            card.status = "failed";
          }
        }
      }
      if (card.status !== "failed" && card.status !== "stopped") {
        const anyDone = card.images.some((im) => im.status === "done");
        card.status = anyDone ? "done" : "failed";
        if (!card.error) card.error = "";
      }
      if (card.images.some((im) => im.status === "done")) await writeRecord(card).catch(() => {});
    } finally {
      running.delete(card.id);
      card.stageNote = "";
      touch(card); patchCard(card);
      if (!running.size) stopBeat();
    }
  }

  async function genOneComfy(I, card, jobId, signal) {
    const J = JOBS();
    if (card.refs && card.refs.some((r) => r.blob)) J.stage(jobId, "upload", `参考图 ×${card.refs.filter((r) => r.blob).length}`);
    J.stage(jobId, "submit");
    const T = window.__MS_WF_TPL__;
    const hit = T && card.wfSel ? T.resolve(state.wfTpls, card.wfSel) : null;
    // 模板卡：提交前按模板现解 path 对账一次（模板页改模式指向后，老卡不跑旧流）
    if (hit && hit.path && card.workflowPath !== hit.path) { card.workflowPath = hit.path; card.offGroups = []; card.offSeeded = false; touch(card); }
    if (adoptWfState(card)) touch(card); // 没开过参数层的卡/新卡也吃该流的全局分组与覆写
    // 没开过参数层＝没播种过关组清单：先按文件旁路态播种再生成（空 offGroups convert 会错误救活静音组）
    if (!card.offSeeded) {
      try {
        const g = await I.comfyWorkflowGroups(card.workflowPath);
        card.offGroups = hit ? I.wfTplSeedOff(hit.mode, g.groups || [], g.seed) : (Array.isArray(g.seed) ? g.seed.slice() : []);
        card.offSeeded = true;
        touch(card); writeWfState(card);
      } catch (_) { /* 播种失败按原样生成，别拦 */ }
    }
    const edits = hit ? T.mergeEdits(hit.mode, card.edits) : (card.edits || {});
    let offGroups = card.offGroups || [];
    if (hit) { // 生成前再对账一次（没开过参数层的卡也吃模板白名单口径）
      try {
        const g = await I.comfyWorkflowGroups(card.workflowPath);
        offGroups = T.effectiveOff(hit.mode, g.groups || [], g.seed, offGroups);
        if (JSON.stringify(offGroups) !== JSON.stringify(card.offGroups || [])) { card.offGroups = offGroups; touch(card); writeWfState(card); }
      } catch (_) { /* 取不到分组按卡记录生成，别拦 */ }
    }
    const res = await I.generateImageComfy({
      prompt: card.prompt,
      workflowPath: card.workflowPath,
      paramEdits: Object.keys(edits).length ? edits : null,
      offGroups,
      authoritative: card.auth !== false,
      refs: (card.refs || []).filter((r) => r.blob).map((r) => ({ blob: r.blob, name: r.name })),
      backend: "auto",
      signal,
    });
    J.stage(jobId, "fetch");
    return res; // {blob, comfySource}：comfySource 供落盘成功后删输出目录原件
  }
  async function genOneApi(I, card, jobId, signal) {
    const J = JOBS();
    J.stage(jobId, "run", card.model || "默认模型");
    const res = await I.generateImage({
      prompt: card.prompt,
      aspectRatio: card.ratio || "auto",
      imageSize: card.imageSize || "1K",
      model: card.model || "",
      profileId: card.profileId || state.api.profileId,
      refs: (card.refs || []).filter((r) => r.blob).map((r) => ({ blob: r.blob, name: r.name })),
      signal,
    });
    return I.resultToBlob(res, signal);
  }

  async function beginJob(card, segNo) {
    const J = JOBS();
    const title = card.title || D().autoTitle(card.prompt);
    const open = J.findOpen("workshop", card.id, segNo);
    if (open && (open.status === "queued" || open.status === "running")) { J.reopen(open.id); return open.id; }
    return J.start({
      module: "workshop", work: card.id, segNo,
      label: `${title} #${segNo}`, status: "queued",
      meta: { backend: card.backend === "comfy" ? "ComfyUI" : "图片API", wf: card.workflowPath || "", file: "" },
    });
  }
  function requestStopCard(card) {
    const entry = running.get(card.id);
    if (!entry) return;
    entry.jobIds.forEach((id) => JOBS().requestStop(id));
    entry.ctrl.abort();
  }
  function startBeat() {
    if (beatTimer) return;
    beatTimer = setInterval(() => {
      running.forEach((entry) => entry.jobIds.forEach((id) => JOBS().beat(id)));
    }, 2000);
  }
  function stopBeat() { if (beatTimer) { clearInterval(beatTimer); beatTimer = null; } }

  /* ===== 落盘 ===== */
  function diskRel(card, name) { const dir = D().cardDirRel(state.sub, card); return dir + "/" + name; }
  // 软删除回收站：`<sub>/.trash/`。不硬删——挪进去＋manifest 记原路径，用户可手动还原。
  const TRASH_NAME = ".trash";
  function trashRel(...parts) { return [state.sub, TRASH_NAME, ...parts].filter(Boolean).join("/"); }
  async function moveToTrash(srcRel, tag) {
    const F = FS(), token = F.rootRelToken("", "workshop");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const name = `${stamp}-${tag}`;
    await F.moveTo(token, srcRel, trashRel(name));
    let rows = [];
    try { rows = JSON.parse((await F.readText(token, trashRel("manifest.json"))).text).rows || []; } catch (_) {}
    rows.push({ at: new Date().toISOString(), name, from: srcRel });
    await F.writeText(token, trashRel("manifest.json"), JSON.stringify({ rows }, null, 2));
    return name;
  }
  async function writeResult(card, name, blob, mime, src) {
    const F = FS();
    await F.writeBinary(F.rootRelToken("", "workshop"), diskRel(card, name), blob, mime);
    card.images.forEach((im) => { if (im.file === name) im.saved = true; });
    // 落盘成功才删（失败即 throw，原件留着兜底）；fire-and-forget，不拦出图流程
    if (src && comfyTakeover) takeOverComfySource(src);
  }
  async function writeRecord(card) {
    if (!state.root.granted) return;
    const F = FS();
    const lines = [
      `# ${card.title || D().autoTitle(card.prompt)}`,
      `- 主题：${card.topic || D().UNCLASSIFIED}`,
      `- 时间：${new Date(card.updatedAt).toLocaleString("zh-CN")}`,
      `- 后端：${card.backend === "comfy" ? "ComfyUI（" + (card.workflowPath || "") + "）" : "图片 API（" + (card.model || "默认模型") + "）"}`,
      `- 张数：${D().countDone(card)}/${(card.images || []).length}`,
      `- 参考图：${(card.refs || []).map((r) => r.name).join("、") || "无"}`,
      "", "## 提示词", "", String(card.prompt || "").trim(), "",
      "## 参数", "", "```json", JSON.stringify({ edits: card.edits, offGroups: card.offGroups, auth: card.auth !== false, ratio: card.ratio, imageSize: card.imageSize }, null, 2), "```", "",
      "## 文件", "",
      ...(card.images || []).map((im) => `- ${im.file || "（未落盘）"} · ${im.status}${im.error ? " · " + im.error : ""}${im.prompt ? "\n  - 当次提示词：" + String(im.prompt).replace(/\r?\n/g, " ") : ""}`),
    ];
    await F.writeText(F.rootRelToken("", "workshop"), diskRel(card, "记录.md"), lines.join("\n"));
  }
  async function loadDiskUrl(card, i) {
    const im = card.images[i];
    if (!im || im.url || !im.file || !state.root.granted) return im?.url || "";
    try {
      const F = FS();
      const file = await F.readBlob(F.rootRelToken("", "workshop"), diskRel(card, im.file));
      im.url = URL.createObjectURL(file);
      return im.url;
    } catch (_) { return ""; }
  }
  async function downloadImage(im) {
    let blob = im.blob;
    if (!blob && im.url) { try { blob = await (await fetch(im.url)).blob(); } catch (_) {} }
    if (!blob && im.file && state.root.granted) {
      try { blob = await FS().readBlob(FS().rootRelToken("", "workshop"), diskRel(detailCard, im.file)); } catch (_) {}
    }
    if (!blob) { toast("这张图不在本机（未落盘且页面已重开），请重新生成", true); return; }
    const a = el("a");
    a.href = URL.createObjectURL(blob);
    a.download = im.file || "image.png";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  /* ===== 详情弹层 ===== */
  const detailModal = $("#detailModal");
  async function openDetail(card) {
    detailCard = card;
    $("#detailTitle").textContent = (card.title || D().autoTitle(card.prompt)) + " · 结果";
    const grid = $("#detailGrid");
    grid.replaceChildren();
    const meta = $("#detailMeta");
    meta.textContent = `${card.backend === "comfy" ? "ComfyUI · " + (card.workflowPath || "") : "图片 API · " + (card.model || "默认模型")}｜比例 ${card.ratio || "-"}｜参考 ${(card.refs || []).map((r) => r.name).join("、") || "无"}`;
    for (const im of card.images) {
      const cell = el("div", "detail-cell");
      const url = im.url || await loadDiskUrl(card, card.images.indexOf(im));
      if (url) { const x = el("img"); x.src = url; x.alt = im.file || ""; cell.appendChild(x); }
      else cell.appendChild(el("div", "res-thumb is-pending", im.status === "failed" ? "失败" : "无图"));
      if (im.prompt) {
        const pb = el("p", "cell-prompt");
        pb.textContent = im.prompt;
        cell.appendChild(pb);
      }
      const foot = el("div", "cell-foot");
      foot.appendChild(el("span", "grow", im.file || im.error || im.status));
      if (im.prompt && im.prompt !== (card.prompt || "").trim()) {
        const reuse = el("button", "ghost-btn", "用这词");
        reuse.type = "button"; reuse.title = "把这轮的提示词写回卡片并编辑";
        reuse.addEventListener("click", () => {
          card.prompt = im.prompt; touch(card); patchCard(card);
          detailModal.hidden = true; detailCard = null; // 别留详情层在底下叠着
          openPromptModal(card);
        });
        foot.appendChild(reuse);
      }
      if (im.status === "done") {
        const dl = el("button", "ghost-btn", "下载");
        dl.type = "button"; dl.addEventListener("click", () => downloadImage(im));
        foot.appendChild(dl);
        if (!im.saved && state.root.granted && im.blob) {
          const sv = el("button", "ghost-btn", "存盘");
          sv.type = "button";
          sv.addEventListener("click", async () => {
            try { await writeResult(card, im.file, im.blob, im.mime, im.comfySource); touch(card); patchCard(card); sv.textContent = "已存"; sv.disabled = true; }
            catch (error) { toast(`落盘失败：${error?.message || error}`, true); }
          });
          foot.appendChild(sv);
        }
      }
      cell.appendChild(foot);
      grid.appendChild(cell);
    }
    const pendingSaved = card.images.some((im) => im.status === "done" && !im.saved);
    $("#detailSaveAll").hidden = !(pendingSaved && state.root.granted);
    detailModal.hidden = false;
  }
  $("#detailClose").addEventListener("click", () => { detailModal.hidden = true; detailCard = null; });
  /* ===== 单图大图预览（手动素材/参考图缩略点开；结果图仍走详情弹层对比） ===== */
  const viewModal = $("#viewModal");
  function openView(item, note) {
    const stage = $("#viewStage");
    stage.replaceChildren();
    if (item.url) { const x = el("img"); x.src = item.url; x.alt = item.name || ""; stage.appendChild(x); }
    else stage.appendChild(el("span", "view-empty", "这张图不在本机（未落盘且页面已重开），请重新添加"));
    $("#viewTitle").textContent = item.name || "图片";
    if (note) $("#viewTitle").textContent += " · " + note;
    const dl = $("#viewDownload");
    dl.hidden = !(item.blob || item.url);
    dl.onclick = () => downloadImage({ blob: item.blob, url: item.url, file: item.name });
    viewModal.hidden = false;
  }
  $("#viewClose").addEventListener("click", () => { viewModal.hidden = true; });
  $("#detailSaveAll").addEventListener("click", async () => {
    const card = detailCard;
    if (!card) return;
    for (const im of card.images) {
      if (im.status === "done" && !im.saved) {
        let blob = im.blob;
        if (!blob && im.url) blob = await (await fetch(im.url)).blob();
        if (blob) { try { await writeResult(card, im.file, blob, im.mime, im.comfySource); } catch (error) { toast(`「${im.file}」落盘失败：${error?.message || error}`, true); } }
      }
    }
    touch(card); patchCard(card); openDetail(card);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!confirmModal.hidden) settleConfirm(false);
    else if (!viewModal.hidden) viewModal.hidden = true;
    else if (!promptModal.hidden) { promptModal.hidden = true; const c = promptCard; promptCard = null; if (c) { touch(c); patchCard(c); } }
    else if (!detailModal.hidden) { detailModal.hidden = true; detailCard = null; }
    else if (!paramsModal.hidden) { paramsModal.hidden = true; paramsCard = null; }
    else if (!refModal.hidden) { refModal.hidden = true; refTargetCard = null; }
  });
  [refModal, detailModal, paramsModal, viewModal].forEach((m) => m.addEventListener("click", (e) => {
    if (e.target !== m) return;
    m.hidden = true;
    if (m === refModal) refTargetCard = null;
    else if (m === detailModal) detailCard = null;
    else if (m === paramsModal) paramsCard = null;
  }));

  /* ===== 页内确认弹层（别用 window.confirm：被「禁止再创建对话框」或宿主 iframe 静默吞掉＝点了没反应） ===== */
  const confirmModal = $("#confirmModal");
  let confirmResolve = null;
  // extra={label,value}：可选第三钮（删卡「连目录一起删/只删记录」双选用）
  function askConfirm(title, text, yesLabel, extra) {
    return new Promise((resolve) => {
      $("#confirmTitle").textContent = title;
      $("#confirmText").textContent = text;
      $("#confirmYes").textContent = yesLabel || "删除";
      const ex = $("#confirmExtra");
      ex.hidden = !extra;
      if (extra) ex.textContent = extra.label;
      confirmResolve = resolve;
      confirmModal.hidden = false;
    });
  }
  function settleConfirm(ok) {
    confirmModal.hidden = true;
    const fn = confirmResolve; confirmResolve = null;
    if (fn) fn(ok);
  }
  $("#confirmYes").addEventListener("click", () => settleConfirm(true));
  $("#confirmNo").addEventListener("click", () => settleConfirm(false));
  $("#confirmExtra").addEventListener("click", () => settleConfirm("extra"));
  confirmModal.addEventListener("click", (e) => { if (e.target === confirmModal) settleConfirm(false); });

  /* ===== 提示词弹层：大编辑区 + 参考图/结果图缩略（点缩略图插文件名，图与词绑定） ===== */
  const promptModal = $("#promptModal");
  let promptCard = null;
  $("#promptArea").addEventListener("input", () => { // 常驻节点：只绑一次，写当前卡（别在 open 里反复挂）
    if (promptCard) { promptCard.prompt = $("#promptArea").value; touch(promptCard); }
  });
  async function openPromptModal(card) {
    promptCard = card;
    $("#promptTitle").textContent = "提示词 · " + (card.title || D().autoTitle(card.prompt));
    const area = $("#promptArea");
    area.value = card.prompt || "";
    const host = $("#promptImgs");
    host.replaceChildren();
    const chips = (list, label, getName) => {
      if (!list.length) return;
      host.appendChild(el("p", "prompt-imgs-label", label));
      const row = el("div", "prompt-imgs-row");
      list.forEach((item) => {
        const name = getName(item);
        const cell = el("button", "prompt-img");
        cell.type = "button"; cell.title = "插入文件名：" + name;
        const im = el("img");
        if (item.url) im.src = item.url;
        else if (item.blob) im.src = item.url = URL.createObjectURL(item.blob);
        if (im.src) cell.appendChild(im); else cell.classList.add("is-missing");
        cell.appendChild(el("span", "pi-name", name || "—"));
        cell.addEventListener("click", () => {
          const pos = area.selectionStart == null ? area.value.length : area.selectionStart;
          area.value = area.value.slice(0, pos) + name + area.value.slice(area.selectionEnd || pos);
          area.dispatchEvent(new Event("input"));
          area.focus();
          area.setSelectionRange(pos + name.length, pos + name.length);
        });
        row.appendChild(cell);
        if (!im.src && item.status === "done") { // 重开页的结果图：磁盘补预览
          loadDiskUrl(card, card.images.indexOf(item)).then((url) => {
            if (url && promptCard === card) { im.src = url; cell.appendChild(im); cell.classList.remove("is-missing"); }
          }).catch(() => {});
        }
      });
      host.appendChild(row);
    };
    chips((card.refs || []).filter((r) => r.blob || r.url), "参考图", (r) => r.name);
    chips((card.images || []).filter((im) => im.status === "done"), "结果图", (im) => im.file);
    promptModal.hidden = false;
  }
  $("#promptClose").addEventListener("click", async () => {
    promptModal.hidden = true;
    const card = promptCard;
    promptCard = null;
    if (card) { touch(card); patchCard(card); }
  });
  $("#promptCopy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText($("#promptArea").value); toast("已复制提示词"); }
    catch (_) { toast("复制失败，请手动全选复制", true); }
  });
  promptModal.addEventListener("click", (e) => {
    if (e.target !== promptModal) return;
    promptModal.hidden = true;
    const card = promptCard; promptCard = null;
    if (card) { touch(card); patchCard(card); }
  });

  /* ===== 卡片增删 ===== */
  async function removeCard(card) {
    const entry = running.get(card.id);
    if (entry) { entry.jobIds.forEach((id) => JOBS().stopped(id, "删卡终止")); entry.ctrl.abort(); running.delete(card.id); if (!running.size) stopBeat(); }
    let mode = "index";
    if (state.root.granted && (card.images || []).some((im) => im.file)) {
      // 三选：危险钮＝连存储根「出图/<主题>/<卡id>」整夹挪进 .trash（软删可复原），中钮＝只删本页记录（文件保留）
      const r = await askConfirm("删除卡片",
        `删除卡片「${card.title || D().autoTitle(card.prompt) || "未命名"}」？「删除记录+文件」会把存储根里的出图文件夹（含记录.md）整体挪进 ${TRASH_NAME}/，可复原；「只删记录」保留文件。`,
        "删除记录+文件", { label: "只删记录" });
      if (!r) return;
      mode = r === "extra" ? "index" : "disk";
    } else {
      const ok = await askConfirm("删除卡片", `删除卡片「${card.title || D().autoTitle(card.prompt) || "未命名"}」？已落盘的文件保留在存储根，只删本页记录。`, "删除");
      if (!ok) return;
    }
    if (mode === "disk") {
      try { await moveToTrash(D().cardDirRel(state.sub, card), card.id); }
      catch (error) { if (error?.name !== "NotFoundError") toast(`移入回收站失败（记录仍删除）：${error?.message || error}`, true); }
    }
    purgeCardRefs(card);
    state.cards = state.cards.filter((c) => c.id !== card.id);
    saveIndex(); render();
  }
  function newCard() {
    const card = D().normalize(D().newCard());
    card.topic = (() => { try { return localStorage.getItem(D().TOPIC_KEY) || ""; } catch (_) { return ""; } })();
    if (card.backend === "comfy" && state.comfy.workflows.length) card.workflowPath = state.comfy.workflows[0].path;
    if (card.backend === "api") card.profileId = state.api.profileId;
    state.cards.unshift(card);
    saveIndex(); render();
    openPromptModal(card); // 卡上无提示词框：新卡直接开弹层落笔
  }
  $("#newBtn").addEventListener("click", () => newCard());
  $("#refreshBtn").addEventListener("click", () => { refreshRoot().then(refreshBackends); });

  /* ===== 尺寸档 + 主题记忆 ===== */
  function setupSize() {
    let saved = "standard";
    try { saved = localStorage.getItem(D().SIZE_KEY) || "standard"; } catch (_) {}
    state.size = ["compact", "standard", "large"].includes(saved) ? saved : "standard";
    document.querySelectorAll(".grid-size-btn").forEach((b) => b.classList.toggle("is-active", b.dataset.size === state.size));
    document.querySelectorAll(".grid-size-btn").forEach((b) => b.addEventListener("click", () => {
      state.size = b.dataset.size;
      try { localStorage.setItem(D().SIZE_KEY, state.size); } catch (_) {}
      document.querySelectorAll(".grid-size-btn").forEach((x) => x.classList.toggle("is-active", x === b));
      render();
    }));
  }
  // 主题输入记忆：change 时落到 TOPIC_KEY（新卡预填）
  document.addEventListener("change", (e) => {
    if (e.target instanceof HTMLInputElement && e.target.classList.contains("pc-topic-input")) {
      try { localStorage.setItem(D().TOPIC_KEY, e.target.value.trim()); } catch (_) {}
    }
  }, true);

  /* ===== 配置热更（storage 事件，同画布双 iframe 契约） ===== */
  let configDebounce = null;
  window.addEventListener("storage", (event) => {
    if (!event.key) return;
    if (event.key.startsWith("manshiguang:task-jobs") || event.key === "manshiguang:canvas-comfyui" || event.key === "manshiguang:canvas-api-profiles") {
      clearTimeout(configDebounce);
      configDebounce = setTimeout(() => { refreshRoot().then(refreshBackends); }, 200);
    }
  });

  /* ===== 队列页重试：逐卡按 work=card.id 消费（takeRetries 的 work 过滤即按卡收，绝不吞其它模块的意图） ===== */
  function drainRetries() {
    const J = JOBS();
    if (!J) return;
    state.cards.forEach((card) => {
      let hits = [];
      try { hits = J.takeRetries(card.id); } catch (_) { return; }
      if (hits.length && !running.has(card.id)) window.setTimeout(() => runCard(card), 300);
    });
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) drainRetries(); });

  /* ===== boot ===== */
  const datalist = el("datalist"); datalist.id = "ws-topic-datalist"; document.body.appendChild(datalist);
  function syncTopicDatalist() {
    datalist.replaceChildren();
    D().topicsOf(state.cards).forEach((t) => { const op = el("option"); op.value = t; datalist.appendChild(op); });
  }
  (async function boot() {
    setupSize();
    state.cards = D().loadCards().map((c) => {
      // 重开页：上轮 running/queued 的卡回落成 stopped（owner 已死，台账读侧同口径判「已中断」）
      if (c.status === "running" || c.status === "queued") { c.status = "stopped"; c.error = c.error || "页面重载，任务已中断"; }
      (c.images || []).forEach((im) => { if (im.status === "pending") im.status = "stopped"; });
      return c;
    });
    saveIndex();
    syncTopicDatalist();
    render();
    await hydrateRefs();     // 参考图 blob 从 IndexedDB 回填（重开不再要重传）
    sweepOrphanRefs().catch(() => {});
    await refreshRoot();
    await refreshBackends();
    syncTopicDatalist();
    render();
    drainRetries();
  })().catch((error) => toast(`工坊初始化失败：${error?.message || error}`, true));
})();
