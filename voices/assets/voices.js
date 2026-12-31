// 音色库视图层：音色卡网格 + 双后端试听编排（API 三协议 / ComfyUI 出音频工作流）+ voices 根落盘 + 任务台账接线。
// 链路复用：合成 __MS_VOICE_TTS__（协议层，配置只读自画布同键）、ComfyUI __MS_STORY_IMG__
// （comfyAudioWorkflows/generateAudioComfy，管道与出图同实现，配置只读 manshiguang:canvas-comfyui）、
// 落盘 __MS_STORY_FS__（vroot: 域）、台账 __MS_TASK_JOBS__（module:"voice"）、卡片模型 __MS_VOICE_CARDS__。
// 硬边界：本页不另存 API/ComfyUI 配置（增改去 设置）；拒绝一律 throw Error(中文) 上卡，不静默成功。
(() => {
  "use strict";

  const D = () => window.__MS_VOICE_CARDS__;
  const FS = () => window.__MS_STORY_FS__;
  const T = () => window.__MS_VOICE_TTS__;
  const JOBS = () => window.__MS_TASK_JOBS__;
  const IMG = () => window.__MS_STORY_IMG__ || null;

  const $ = (sel, root) => (root || document).querySelector(sel);
  const body = $("#wsBody");
  const toastEl = $("#wsToast");
  const groupPills = $("#groupPills");

  // 预设音色清单：MiniMax 无「列音色」端点，口径抄画布 voice-inspector 的 18 条（中英各半）。
  const PRESET_VOICES = [
    { value: "Chinese (Mandarin)_Reliable_Executive", label: "可靠总裁（男）" },
    { value: "Chinese (Mandarin)_Unrestrained_Young_Man", label: "不羁少年（男）" },
    { value: "Chinese (Mandarin)_Gentleman", label: "温润绅士（男）" },
    { value: "Chinese (Mandarin)_Southern_Young_Man", label: "南方青年（男）" },
    { value: "Chinese (Mandarin)_Male_Announcer", label: "男播报员（男）" },
    { value: "Chinese (Mandarin)_Pure-hearted_Boy", label: "纯真少年（男）" },
    { value: "Chinese (Mandarin)_Mature_Woman", label: "成熟姐姐（女）" },
    { value: "Chinese (Mandarin)_Kind-hearted_Antie", label: "亲切阿姨（女）" },
    { value: "Chinese (Mandarin)_Warm_Bestie", label: "温暖闺蜜（女）" },
    { value: "Chinese (Mandarin)_Sweet_Lady", label: "甜美女声（女）" },
    { value: "Chinese (Mandarin)_Radio_Host", label: "电台主持（女）" },
    { value: "Chinese (Mandarin)_Warm_Girl", label: "暖心女孩（女）" },
    { value: "English_expressive_narrator", label: "Expressive Narrator（男）" },
    { value: "English_magnetic_voiced_man", label: "Magnetic Male（男）" },
    { value: "English_Trustworth_Man", label: "Trustworthy Man（男）" },
    { value: "English_radiant_girl", label: "Radiant Girl（女）" },
    { value: "English_compelling_lady1", label: "Compelling Lady（女）" },
    { value: "English_CalmWoman", label: "Calm Woman（女）" },
  ];
  const EMOTION_LABELS = { happy: "开心", sad: "悲伤", angry: "愤怒", fearful: "害怕", disgusted: "厌恶", surprised: "惊讶", neutral: "平静" };
  const DEFAULT_MODELS = ["speech-2.8-hd", "speech-2.8-turbo", "speech-2.6-hd", "speech-2.6-turbo"];
  const AUDIO_EXT_RE = /\.(mp3|wav|ogg|m4a|aac|flac|opus)$/i;

  const state = {
    cards: [],
    group: "__all__",   // 项目筛选键：__all__ / __none__（未归档）/ 项目名
    projects: [],       // 项目登记（group 值注册表，空壳占位）
    search: "",
    size: "standard",
    sub: "",            // voices 根塌陷快照（effectiveSubdir）
    root: { granted: false, name: "" },
    profiles: [],       // 语音 API 配置卡（只读）
    activeId: "",
    remoteVoices: null, // 端点列缓存（null＝没拉/拉不了）
    remoteLoading: false,
    qwen: null,         // 千问音色表（assets/qwen-voices.json，平台文档同源）
    qwenLoading: false,
    comfy: { ready: false, missing: [], workflows: [], loading: false }, // ComfyUI 后端就绪态 + 出音频工作流
  };
  const running = new Map(); // cardId -> { ctrl, jobIds:Set }
  let beatTimer = null;
  let toastTimer = null;

  // 「存后删除原文件」（工坊同款，全局非按卡）：样本落盘成功后删 ComfyUI 输出目录原件，防双份·不可还原
  const TAKEOVER_KEY = "manshiguang:voice:comfy-takeover";
  let comfyTakeover = true;
  try { comfyTakeover = localStorage.getItem(TAKEOVER_KEY) !== "0"; } catch (_) {}
  // 收尾兜底动作，样本都已落盘：任何未删/失败一律静默（宁留双份不误伤），绝不弹红条打扰结果。
  function takeOverComfySource(src) {
    if (!src || !src.name) return;
    fetch("/__comfy_cleanup/", {
      method: "POST", headers: { "Content-Type": "application/json" }, mode: "same-origin",
      body: JSON.stringify({ base: src.base, files: [{ name: src.name, subfolder: src.subfolder, type: src.type }] }),
    }).catch(() => {});
  }

  function toast(text, bad) {
    toastEl.textContent = text;
    toastEl.hidden = false;
    toastEl.classList.toggle("is-bad", !!bad);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3200);
    if (bad && JOBS() && JOBS().logError) { try { JOBS().logError("voice", text); } catch (_) {} }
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
  function saveIndex() { D().persistCards(state.cards); }
  function touch(card) { card.updatedAt = Date.now(); saveIndex(); }

  /* ===== 顶栏：存储根（vroot: 域） ===== */
  async function refreshRoot() {
    const F = FS();
    try {
      const rec = await F.getRootRecord("voices");
      const granted = rec?.handle ? await F.hasRoot("voices") : false;
      state.root = { granted, name: rec?.name || "" };
      state.sub = rec?.handle ? await F.effectiveSubdir("voices") : "音色库";
    } catch (_) { state.root = { granted: false, name: "" }; }
    const chip = $("#rootChip");
    const txt = $("#rootChipText");
    if (state.root.granted) {
      chip.className = "root-chip is-ok";
      const tail = state.sub ? `\\${state.sub}\\音色\\…` : "\\音色\\…";
      txt.textContent = `存储根「${state.root.name || "已授权"}」${tail}`;
      chip.title = "试听样本与记录落本目录；换根请到 设置→常用";
    } else {
      chip.className = "root-chip is-warn";
      txt.textContent = "存储根未授权 · 样本仅页内试听/下载（去 设置→常用 授权「音色库」）";
      chip.title = "在 设置 → 常用 → 音色库存储目录 完成一次授权";
    }
  }

  /* ===== 语音配置（只读自画布同键） ===== */
  function refreshProfiles() {
    const r = T().readProfiles();
    state.profiles = r.profiles;
    state.activeId = r.activeId;
    // 卡上失效选择回落：配置被删→清空；无 profileId→用 active
    for (const c of state.cards) {
      if (c.profileId && !state.profiles.some((p) => p.id === c.profileId)) c.profileId = "";
    }
    saveIndex();
    // 千问配置在用→预取音色表（卡上音色名回显要用，一次会话拉一遍）
    if (state.profiles.some(isQwenProfile) && !state.qwen && !state.qwenLoading) loadQwenVoices();
    render();
  }

  /* ===== ComfyUI 后端就绪态 + 出音频工作流清单（配置只读画布 comfyui 键，池/选机全在 story-img） ===== */
  let comfyPending = false;
  async function refreshComfy() {
    if (state.comfy.loading) { comfyPending = true; return; } // 读盘进行中去重，结束后补跑一次
    const I = IMG();
    if (!I) { state.comfy = { ready: false, missing: ["ComfyUI 复用层未加载（刷新页面）"], workflows: [], loading: false }; render(); return; }
    const cfg = I.comfyConfig();
    state.comfy.ready = !!cfg.ready;
    state.comfy.missing = cfg.missing || [];
    if (!cfg.ready) { state.comfy.workflows = []; render(); return; }
    state.comfy.loading = true; render();
    try { state.comfy.workflows = await I.comfyAudioWorkflows(cfg.profile); }
    catch (error) { state.comfy.workflows = []; toast(`读取出音频工作流失败：${error?.message || error}`, true); }
    state.comfy.loading = false;
    if (comfyPending) { comfyPending = false; return refreshComfy(); } // 读盘中来了变更：按新勾选再读一遍
    // 卡上失效工作流回落：勾选被删/换根后路径不存在→清空，首项兜底
    const rawPaths = new Set(state.comfy.workflows.map((w) => w.path));
    for (const c of state.cards) {
      if (c.backend === "comfy" && c.workflowPath && !rawPaths.has(c.workflowPath)) { c.workflowPath = ""; c.edits = {}; c.offGroups = []; c.offSeeded = false; }
      if (c.backend === "comfy" && !c.workflowPath && state.comfy.workflows.length) c.workflowPath = state.comfy.workflows[0].path;
    }
    saveIndex();
    render();
  }

  /* ===== 项目条：group 升级＝项目（登记表 ∪ 卡上实际分组；空壳项目也显示） ===== */
  function syncProjects() {
    const known = new Set(state.projects.map((p) => p.name));
    let dirty = false;
    D().groupsOf(state.cards).forEach((g) => {
      if (!known.has(g)) { state.projects.push({ name: g, createdAt: Date.now() }); known.add(g); dirty = true; }
    });
    if (dirty) D().persistProjects(state.projects);
  }
  function renderGroups() {
    syncProjects();
    groupPills.replaceChildren();
    const countOf = (key, label) => key === "__all__" ? state.cards.length
      : key === "__none__" ? state.cards.filter((c) => !c.group).length
      : state.cards.filter((c) => c.group === label).length;
    const mk = (key, label, opts = {}) => {
      const btn = el("button", "topic-pill" + (state.group === key ? " is-active" : ""));
      btn.type = "button";
      btn.append(label);
      btn.appendChild(el("span", "pill-n", String(countOf(key, label))));
      btn.addEventListener("click", () => { state.group = key; render(); });
      if (opts.project) {
        btn.classList.add("pill-proj");
        btn.title = "项目「" + label + "」：右键改名 / 删除登记（卡保留）";
        btn.addEventListener("contextmenu", (e) => { e.preventDefault(); projectMenu(label, e.clientX, e.clientY); });
      }
      return btn;
    };
    groupPills.appendChild(mk("__all__", "全部"));
    state.projects.forEach((p) => groupPills.appendChild(mk(p.name, p.name, { project: true })));
    if (state.cards.some((c) => !c.group)) groupPills.appendChild(mk("__none__", D().UNCLASSIFIED));
    const add = el("button", "topic-pill pill-add", "＋项目");
    add.type = "button";
    add.title = "新建项目（= 分组：落盘多一层目录，卡片归组管理）";
    add.addEventListener("click", () => newProject());
    groupPills.appendChild(add);
  }
  async function newProject() {
    const name = D().safeGroup(await askInput("新建项目", "项目名（一个剧/一期活动＝一个项目）", ""));
    if (!name) return;
    if (state.projects.some((p) => p.name === name)) { state.group = name; render(); toast("已切到项目「" + name + "」"); return; }
    state.projects.push({ name, createdAt: Date.now() });
    D().persistProjects(state.projects);
    state.group = name; render();
    toast("项目「" + name + "」已建，新建卡自动归入");
  }
  // 轻量输入框（页内弹层，避免原生 prompt 被 iframe 吞——confirmModal 同款理由）
  let inputResolve = null;
  function askInput(title, placeholder, initial) {
    $("#inputTitle").textContent = title;
    const inp = $("#inputBox");
    inp.value = initial || ""; inp.placeholder = placeholder || "";
    $("#inputModal").hidden = false;
    window.setTimeout(() => { inp.focus(); inp.select(); }, 40);
    return new Promise((resolve) => { inputResolve = resolve; });
  }
  function settleInput(ok) {
    $("#inputModal").hidden = true;
    const fn = inputResolve; inputResolve = null;
    if (fn) fn(ok ? $("#inputBox").value.trim() : "");
  }
  function projectMenu(name, x, y) {
    closeProjectMenu();
    const menu = el("div", "proj-menu");
    menu.id = "projMenu";
    const mkItem = (label, fn, danger) => {
      const b = el("button", "proj-menu-item" + (danger ? " is-danger" : ""), label);
      b.type = "button";
      b.addEventListener("click", async () => { closeProjectMenu(); await fn(); });
      menu.appendChild(b);
    };
    mkItem("重命名项目", async () => {
      const nn = D().safeGroup(await askInput("重命名项目", "新项目名", name));
      if (!nn || nn === name) return;
      state.projects = state.projects.map((p) => p.name === name ? { ...p, name: nn } : p);
      state.cards.forEach((c) => { if (c.group === name) c.group = nn; });
      D().persistProjects(state.projects); saveIndex();
      if (state.group === name) state.group = nn;
      render(); toast("项目已重命名（磁盘旧目录保留，新试听落新目录）");
    });
    mkItem("删除登记（卡移入未归类）", async () => {
      const ok = await askConfirm("删除项目登记", `删除项目「${name}」？卡不删，统一移入「${D().UNCLASSIFIED}」；已落盘目录不动。`, "删除登记");
      if (!ok) return;
      state.projects = state.projects.filter((p) => p.name !== name);
      state.cards.forEach((c) => { if (c.group === name) c.group = ""; });
      D().persistProjects(state.projects); saveIndex();
      if (state.group === name) state.group = "__all__";
      render();
    }, true);
    menu.style.cssText = `left:${x}px;top:${y}px`;
    document.body.appendChild(menu);
    window.setTimeout(() => document.addEventListener("mousedown", closeProjectMenu, { once: true }), 0);
  }
  function closeProjectMenu() { const m = $("#projMenu"); if (m) m.remove(); }
  $("#searchInput").addEventListener("input", (e) => { state.search = e.target.value; render(); });

  /* ===== 网格渲染（整块重建＋存/回填 scrollTop；单卡局部刷新走 patchCard） ===== */
  function render() {
    const keep = document.scrollingElement.scrollTop;
    renderGroups();
    syncGroupDatalist();
    const list = D().sortCards(D().filterCards(state.cards, state.group).filter((c) => D().matchSearch(c, state.search)));
    body.replaceChildren();
    const grid = el("div", "ws-grid grid-" + state.size);
    const q = state.search.trim();
    if (!list.length) {
      const empty = el("div", "ws-empty");
      empty.appendChild(svgIcon(q ? "s-icon-search" : "s-icon-voice"));
      empty.appendChild(el("strong", null, q ? `没有含「${q}」的音色卡` : (state.cards.length ? "该项目下还没有音色卡" : "还没有音色卡")));
      empty.appendChild(el("p", null, q ? "换个关键词，或清空搜索框看全部。" : (state.cards.length ? "换个项目看看，或点右上 ＋ 新建。" : "点右上 ＋ 新建第一张：定音色（可选 AI 设计）、写人物设定与试听文本，每点一次试听出一段并自动存盘。")));
      grid.appendChild(empty);
    }
    list.forEach((card) => grid.appendChild(makeCard(card)));
    body.appendChild(grid);
    document.scrollingElement.scrollTop = keep;
  }
  function patchCard(card) {
    const node = body.querySelector(`[data-card="${CSS.escape(card.id)}"]`);
    if (!node) { render(); return; }
    const keep = document.scrollingElement.scrollTop;
    node.replaceWith(makeCard(card));
    document.scrollingElement.scrollTop = keep;
  }

  /* ===== 单卡 DOM ===== */
  function makeCard(card) {
    const root = el("div", `ws-card is-${card.status}`);
    root.dataset.card = card.id;

    // 头：状态点 + 音色名 + 徽标 + 删除
    const top = el("div", "pc-top");
    top.appendChild(el("span", "status-dot"));
    const title = el("input", "pc-title");
    title.type = "text";
    title.value = card.title || "";
    title.placeholder = "音色名（留空自动取音色 ID）";
    title.addEventListener("change", () => { card.title = title.value.trim(); touch(card); });
    top.appendChild(title);
    const done = D().countDone(card);
    const total = D().countTotal(card);
    top.appendChild(el("span", "pc-badge" + (card.status === "failed" || card.status === "stopped" ? " is-warn" : (card.status === "running" || card.status === "queued" ? " is-live" : "")),
      D().STATUS_TEXT[card.status] + (total ? ` ${done}/${total}` : "")));
    if (card.starred) {
      const star = el("span", "pc-badge", "已定稿");
      star.title = "有正式样本：「" + card.starred + "」";
      star.style.cssText = "border-color:#e3cfa8;color:var(--gold);background:rgba(178,107,0,.06)";
      top.appendChild(star);
    }
    if (card.design || card.clone) {
      const tag = el("span", "pc-badge is-custom", card.design ? "AI 定制" : "已克隆");
      tag.title = card.design ? "音色由 AI 描述设计生成（voice_design）" : "定制音色（参考音频克隆）";
      top.appendChild(tag);
    }
    const del = el("button", "pc-del");
    del.type = "button";
    del.title = "删除卡片";
    del.appendChild(svgIcon("s-icon-trash"));
    del.addEventListener("click", stop(() => removeCard(card)));
    top.appendChild(del);
    root.appendChild(top);

    // 音色 ID：点开选择弹层
    const vBtn = el("button", "pc-voicebtn");
    vBtn.type = "button";
    vBtn.title = card.backend === "comfy" ? "选择音色（ComfyUI 后端不读音色 ID，仅作备注保留，写进 音色.md）" : "选择音色（预设 / 端点列表 / 手输）";
    vBtn.appendChild(el("span", "pb-label", "音色"));
    vBtn.appendChild(el("span", "pb-text" + (card.voiceId ? "" : " is-empty"), presetLabel(card.voiceId) || card.voiceId || "选择音色…"));
    vBtn.appendChild(svgIcon("s-icon-expand"));
    vBtn.addEventListener("click", stop(() => openVoiceModal(card)));
    root.appendChild(vBtn);

    // persona 行（人物设定：性别·年龄·气质；编辑弹层常驻，防 patchCard 重挂丢焦点）
    const perBtn = el("button", "pc-persona");
    perBtn.type = "button";
    perBtn.title = "编辑人物设定（用于 AI 音色设计；期2 剧本分析自动填）";
    const pv = card.persona || {};
    const ptext = [pv.gender, pv.age && pv.age + "岁", pv.temperament].filter(Boolean).join(" · ");
    perBtn.appendChild(el("span", "pb-label", "人设"));
    perBtn.appendChild(el("span", "pb-text" + (ptext ? "" : " is-empty"), ptext || "男/女 · 年龄 · 气质…"));
    perBtn.appendChild(svgIcon("s-icon-expand"));
    perBtn.addEventListener("click", stop(() => openPersonaModal(card)));
    root.appendChild(perBtn);

    // 试听文本按钮
    const pBtn = el("button", "pc-promptbtn");
    pBtn.type = "button";
    pBtn.title = "编辑试听文本";
    pBtn.appendChild(el("span", "pb-label", "试听词"));
    const cur = String(card.sampleText || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
    pBtn.appendChild(el("span", "pb-text" + (cur ? "" : " is-empty"), cur || "写一句试听词…"));
    pBtn.appendChild(svgIcon("s-icon-expand"));
    pBtn.addEventListener("click", stop(() => openSampleModal(card)));
    root.appendChild(pBtn);

    // 参考音频（克隆留档）行
    const refs = el("div", "pc-refs");
    (card.refs || []).forEach((ref, i) => {
      const chip = el("button", "res-play");
      chip.type = "button";
      chip.title = ref.name;
      chip.appendChild(svgIcon("s-icon-play"));
      chip.appendChild(el("span", null, (ref.name || "参考音频").slice(0, 10)));
      chip.addEventListener("click", stop(() => playRef(chip, card, i)));
      refs.appendChild(chip);
      const x = el("button", "res-x");
      x.type = "button"; x.title = "移除";
      x.appendChild(svgIcon("s-icon-close"));
      x.addEventListener("click", stop(() => { const [gone] = card.refs.splice(i, 1); if (gone) refBlobDelete(gone.rid); touch(card); patchCard(card); }));
      refs.appendChild(x);
    });
    const addBtn = el("button", "ref-add");
    addBtn.type = "button";
    addBtn.title = "上传参考音频（mp3/wav/… ≤10MB，留档与后续克隆用）";
    addBtn.appendChild(svgIcon("s-icon-plus"));
    addBtn.disabled = (card.refs || []).length >= D().MAX_REFS;
    addBtn.addEventListener("click", stop(() => pickRefAudio(card)));
    refs.appendChild(addBtn);
    root.appendChild(refs);

    // 选项行：分组 / 配置卡 / 模型 / 语速
    const opts = el("div", "pc-opts");
    const group = el("input", "pc-group-input");
    group.type = "text"; group.value = card.group || ""; group.placeholder = "项目（可空）";
    group.title = "所属项目（= 分组）：留空＝未归类";
    group.setAttribute("list", "ws-group-datalist");
    group.style.cssText = "font:inherit;font-size:12.5px;border:1px solid var(--border);border-radius:8px;background:var(--surface);padding:5px 8px;width:100px";
    group.addEventListener("change", () => { card.group = D().safeGroup(group.value); touch(card); renderGroups(); });
    opts.appendChild(group);

    const backendSel = el("select");
    [["api", "语音 API"], ["comfy", "ComfyUI"]].forEach(([v, t]) => {
      const op = el("option", null, t); op.value = v; if ((card.backend || "api") === v) op.selected = true; backendSel.appendChild(op);
    });
    backendSel.title = "试听后端：语音 API＝三协议 TTS；ComfyUI＝本机/池内出音频工作流";
    backendSel.addEventListener("change", () => {
      card.backend = backendSel.value;
      if (card.backend === "comfy" && !card.workflowPath && state.comfy.workflows.length) card.workflowPath = state.comfy.workflows[0].path;
      touch(card); patchCard(card);
    });
    opts.appendChild(backendSel);

    if (card.backend === "comfy") {
      const wfSel = el("select");
      const ph = el("option", null, state.comfy.loading ? "工作流读取中…" : (state.comfy.ready ? (state.comfy.workflows.length ? "选择工作流…" : "没有已勾选的出音频工作流") : "ComfyUI 未就绪"));
      ph.value = ""; wfSel.appendChild(ph);
      state.comfy.workflows.forEach((w) => { const op = el("option", null, w.name); op.value = w.path; op.title = w.path; wfSel.appendChild(op); });
      wfSel.value = card.workflowPath || "";
      wfSel.disabled = !state.comfy.ready;
      wfSel.title = "候选＝画布 ComfyUI 设置里勾选且判为出音频的工作流（勾选去画布，本页不另配）";
      wfSel.addEventListener("change", () => {
        card.workflowPath = wfSel.value;
        card.edits = {}; card.offGroups = []; card.offSeeded = false; // 换流即清覆写（工坊同款）
        touch(card); patchCard(card);
      });
      opts.appendChild(wfSel);
      if (card.workflowPath) {
        const paramBtn = el("button", "btn-ghost", "参数");
        paramBtn.type = "button";
        paramBtn.style.cssText = "padding:5px 12px;font-size:12.5px";
        paramBtn.addEventListener("click", stop(() => openParamsModal(card)));
        opts.appendChild(paramBtn);
      }
      // 全局开关（非按卡）：样本落盘成功后删 ComfyUI 输出目录原件，防双份·不可还原
      const toLabel = el("label", "opt-label");
      toLabel.title = "开：音频成功存进存储根后，直接删除 ComfyUI 输出目录里的原文件（已存一份，不留双份；不可还原，只对本机 ComfyUI 生效）。关：两边都留。";
      const toChk = el("input"); toChk.type = "checkbox"; toChk.checked = comfyTakeover;
      toChk.addEventListener("change", () => {
        comfyTakeover = toChk.checked;
        try { localStorage.setItem(TAKEOVER_KEY, comfyTakeover ? "1" : "0"); } catch (_) {}
      });
      toLabel.append(toChk, document.createTextNode("存后删除原文件"));
      opts.appendChild(toLabel);
      if (!state.comfy.ready) opts.appendChild(el("span", "opt-label", state.comfy.missing[0] || "ComfyUI 未就绪"));
    } else {
      const pSel = el("select");
      const pph = el("option", null, state.profiles.length ? "当前启用配置" : "未配置语音 API");
      pph.value = ""; pSel.appendChild(pph);
      state.profiles.forEach((p) => {
        const op = el("option", null, (p.name || p.id) + (p.id === state.activeId ? "（启用）" : ""));
        op.value = p.id; if (card.profileId === p.id) op.selected = true; pSel.appendChild(op);
      });
      pSel.title = "只读自 设置→API 设置；「当前启用配置」跟随启用卡切换";
      pSel.addEventListener("change", () => { card.profileId = pSel.value; card.model = ""; touch(card); patchCard(card); });
      opts.appendChild(pSel);

      const profile = state.profiles.find((p) => p.id === (card.profileId || state.activeId)) || null;
      const models = modelChoices(profile);
      const mSel = el("select");
      const mph = el("option", null, "默认模型"); mph.value = ""; mSel.appendChild(mph);
      models.forEach((m) => { const op = el("option", null, m); op.value = m; if (card.model === m) op.selected = true; mSel.appendChild(op); });
      mSel.addEventListener("change", () => { card.model = mSel.value; touch(card); });
      opts.appendChild(mSel);

      const spd = el("input");
      spd.type = "text"; spd.value = card.speed === "" ? "" : String(card.speed); spd.placeholder = "语速1";
      spd.title = "语速（空＝1.0）"; spd.style.cssText = "font:inherit;font-size:12.5px;border:1px solid var(--border);border-radius:8px;background:var(--surface);padding:5px 8px;width:58px";
      spd.addEventListener("change", () => { const v = spd.value.trim(); card.speed = v === "" ? "" : (isNaN(Number(v)) ? "" : v); touch(card); });
      opts.appendChild(spd);

      // 语气（MiniMax emotion，实测网关透传；其他协议忽略）
      const emo = el("select");
      const eph = el("option", null, "语气·默认"); eph.value = ""; emo.appendChild(eph);
      D().EMOTIONS.forEach((v) => { const op = el("option", null, EMOTION_LABELS[v] || v); op.value = v; if (card.emotion === v) op.selected = true; emo.appendChild(op); });
      emo.title = "语气（仅 MiniMax t2a 生效，其他协议自动忽略）";
      emo.addEventListener("change", () => { card.emotion = emo.value; touch(card); });
      opts.appendChild(emo);

      // 千问自由指令：语气/角色/方言/风格一句话（input.instruction，实测生效）
      if (isQwenProfile(profile)) {
        const ins = el("input");
        ins.type = "text"; ins.value = card.instruction || "";
        ins.placeholder = "指令：请用河南话说／焦急地带哭腔…";
        ins.title = "千问「指令控制」：自然语言写语气、角色、方言、风格（≤100 字符，汉字算 2）。填了它就不再套上面的语气枚举。";
        ins.style.cssText = "font:inherit;font-size:12.5px;border:1px solid var(--border);border-radius:8px;background:var(--surface);padding:5px 8px;min-width:0;flex:1 1 150px";
        ins.addEventListener("change", () => { card.instruction = ins.value.trim().slice(0, 120); touch(card); });
        opts.appendChild(ins);
      }
      if (!state.profiles.length) opts.appendChild(el("span", "opt-label", "先到 设置→API 设置 配语音"));
    }
    root.appendChild(opts);

    // 动作行
    const acts = el("div", "pc-actions");
    const isLive = card.status === "running" || card.status === "queued";
    const gen = el("button", "btn-gen");
    gen.type = "button";
    gen.textContent = card.status === "draft" ? "试听" : card.status === "done" ? "再试一版" : "重试";
    if (isLive) { gen.disabled = true; gen.textContent = "合成中…"; }
    else if (card.backend === "comfy") {
      if (!state.comfy.ready) { gen.disabled = true; gen.title = state.comfy.missing[0] || "ComfyUI 未就绪"; }
      else if (!card.workflowPath) { gen.disabled = true; gen.title = "先选一个出音频工作流"; }
      else if (!card.sampleText.trim() && !(card.refs || []).length) { gen.disabled = true; gen.title = "先写试听词（或喂参考音频）"; }
    }
    else if (!card.voiceId) { gen.disabled = true; gen.title = "先选音色"; }
    else if (!card.sampleText.trim()) { gen.disabled = true; gen.title = "先写试听词"; }
    else if (!state.profiles.length) { gen.disabled = true; gen.title = "先到 设置→API 设置 配语音"; }
    gen.addEventListener("click", stop(() => runCard(card)));
    acts.appendChild(gen);
    if (isLive) {
      const stopBtn = el("button", "btn-ghost", "停止");
      stopBtn.type = "button";
      stopBtn.addEventListener("click", stop(() => requestStopCard(card)));
      acts.appendChild(stopBtn);
      acts.appendChild(el("span", "pc-stage", card.stageNote || "合成中…"));
    }
    root.appendChild(acts);
    if (card.error && !isLive) root.appendChild(el("p", "pc-err", card.error));

    // 样本槽行
    if (total) {
      const res = el("div", "pc-results");
      card.clips.forEach((im, i) => {
        const cell = el("button", "res-play " + (im.status === "done" ? (card.starred === im.file ? "is-starred" : "") : im.status === "failed" ? "is-failed" : "is-pending"));
        cell.type = "button";
        cell.title = [im.file, im.error, im.params && "当次参数：" + paramsText(im.params)].filter(Boolean).join(" — ") || D().STATUS_TEXT[card.status];
        if (im.status === "done") {
          cell.appendChild(svgIcon("s-icon-play"));
          if (card.starred === im.file) cell.appendChild(svgIcon("s-icon-star"));
          cell.appendChild(el("span", null, "#" + (i + 1)));
        } else if (im.status === "failed") { cell.appendChild(svgIcon("s-icon-warn")); cell.appendChild(el("span", null, "失败")); }
        else { cell.appendChild(el("span", null, "…")); }
        cell.addEventListener("click", () => { if (im.status === "done") toggleClipPlay(cell, card, i); });
        res.appendChild(cell);
        if (im.status !== "pending" && !isLive) {
          const rx = el("button", "res-x");
          rx.type = "button"; rx.title = im.status === "done" ? "从卡片移除（磁盘文件保留）" : "删除这个失败记录";
          rx.appendChild(svgIcon("s-icon-close"));
          rx.addEventListener("click", stop(() => removeClipSlot(card, i)));
          res.appendChild(rx);
        }
      });
      const openBtn = el("button", "btn-ghost", "详情");
      openBtn.type = "button";
      openBtn.style.cssText = "padding:5px 12px;font-size:12.5px";
      openBtn.addEventListener("click", stop(() => openDetail(card)));
      res.appendChild(openBtn);
      root.appendChild(res);
    }
    return root;
  }
  function removeClipSlot(card, i) {
    const im = card.clips[i];
    if (im && card.starred === im.file) card.starred = "";
    if (im && im.blob) URL.revokeObjectURL(im.url || "");
    card.clips.splice(i, 1);
    if (!card.clips.length && (card.status === "failed" || card.status === "stopped")) { card.status = "draft"; card.error = ""; }
    touch(card); patchCard(card);
  }
  function presetLabel(value) {
    const hit = PRESET_VOICES.find((v) => v.value === value);
    if (hit) return hit.label;
    const t = state.qwen;
    if (t && value) {
      for (const arr of [...Object.values(t.system || {}), ...Object.values(t.basic || {})]) {
        const h = arr.find((x) => x.voice === value);
        if (h) return qwenLabel(h);
      }
    }
    return "";
  }
  function modelChoices(profile) {
    if (profile) {
      const sel = (Array.isArray(profile.selectedModels) ? profile.selectedModels : []).filter(Boolean);
      // 勾选≠启用（同画布两态）：勾了只列启用集（全禁用＝只剩「默认模型」项）；
      // 从没勾过才走旧全量粗筛兜底。
      const disabled = new Set(Array.isArray(profile.disabledModels) ? profile.disabledModels : []);
      if (sel.length) return sel.filter((m) => !disabled.has(m));
      const cat = (Array.isArray(profile.modelCatalog) ? profile.modelCatalog : []).filter((m) => /tts|speech|voice|audio|minimax/i.test(m));
      if (cat.length) return cat.slice(0, 40);
    }
    return DEFAULT_MODELS;
  }
  function paramsText(p) {
    if (p.backend === "comfy") return [`工作流 ${p.wf || "?"}`, p.machine && `机器 ${p.machine}`, p.noSlot && "无音频槽（参考未注入）", p.promptOff && "无文本槽（按流原样）", `覆写 ${p.edits || 0} 项`, `格式 ${p.format || "?"}`].filter(Boolean).join(" · ");
    return [`模型 ${p.model || "默认"}`, `语速 ${p.speed || 1}`, `音调 ${p.pitch || 0}`, `音量 ${p.vol || 1}`, p.instruction && `指令「${p.instruction}」`, p.emotion && `语气 ${EMOTION_LABELS[p.emotion] || p.emotion}`, `格式 ${p.format || "?"}`].filter(Boolean).join(" · ");
  }

  /* ===== 播放（卡上钮 = 单曲互斥；详情内原生 <audio>） ===== */
  let playing = { url: "", node: null };
  function stopClipPlay() {
    if (playing.node) { playing.node.pause(); }
    playing = { url: "", node: null };
    document.querySelectorAll(".res-play.is-auditioning").forEach((n) => n.classList.remove("is-auditioning"));
  }
  async function clipUrl(card, i) {
    const im = card.clips[i];
    if (!im || im.status !== "done") return "";
    if (im.url) return im.url;
    if (im.blob) { im.url = URL.createObjectURL(im.blob); return im.url; }
    return diskClipUrl(card, im);
  }
  async function toggleClipPlay(btn, card, i) {
    const url = await clipUrl(card, i);
    if (!url) { toast("这段音频不在本机（未落盘且页面已重开），请重新试听", true); return; }
    if (playing.node && playing.url === url) { stopClipPlay(); return; }
    stopClipPlay();
    const audio = new Audio(url);
    playing = { url, node: audio };
    btn.classList.add("is-auditioning");
    audio.addEventListener("ended", () => { if (playing.node === audio) stopClipPlay(); });
    audio.play().catch((error) => { stopClipPlay(); toast(`无法播放：${error?.message || error}`, true); });
  }
  async function playRef(btn, card, i) {
    const ref = card.refs[i];
    if (!ref) return;
    if (!ref.blob) {
      const blob = await refBlobGet(ref.rid);
      if (!blob) { toast("参考音频不在本机（重开未回填，请重新上传）", true); return; }
      ref.blob = blob; ref.url = URL.createObjectURL(blob);
    }
    if (playing.node && playing.url === ref.url) { stopClipPlay(); return; }
    stopClipPlay();
    const audio = new Audio(ref.url);
    playing = { url: ref.url, node: audio };
    audio.addEventListener("ended", () => { if (playing.node === audio) stopClipPlay(); });
    audio.play().catch((error) => toast(`无法播放：${error?.message || error}`, true));
  }
  document.addEventListener("click", (e) => { if (!e.target.closest(".res-play")) stopClipPlay(); });

  /* ===== 参考音频：本地上传 → IndexedDB（rid 回填，同工坊口径） ===== */
  const REF_DB = "manshiguang-voice-refs", REF_STORE = "blobs";
  let refDbPromise = null;
  function refDb() {
    if (!refDbPromise) {
      refDbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(REF_DB, 1);
        req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(REF_STORE)) req.result.createObjectStore(REF_STORE); };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error("IndexedDB 打开失败"));
      });
    }
    return refDbPromise;
  }
  async function refBlobPut(rid, blob) {
    const db = await refDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(REF_STORE, "readwrite");
      tx.objectStore(REF_STORE).put(blob, rid);
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
  }
  async function refBlobGet(rid) {
    if (!rid) return null;
    try {
      const db = await refDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(REF_STORE, "readonly");
        const r = tx.objectStore(REF_STORE).get(rid);
        r.onsuccess = () => resolve(r.result || null); r.onerror = () => reject(r.error);
      });
    } catch (_) { return null; }
  }
  async function refBlobDelete(rid) {
    if (!rid) return;
    try {
      const db = await refDb();
      await new Promise((resolve) => {
        const tx = db.transaction(REF_STORE, "readwrite");
        tx.objectStore(REF_STORE).delete(rid);
        tx.oncomplete = resolve; tx.onerror = resolve;
      });
    } catch (_) {}
  }
  async function hydrateRefs() {
    const jobs = [];
    state.cards.forEach((card) => (card.refs || []).forEach((ref) => {
      if (!ref.blob && ref.rid) jobs.push(refBlobGet(ref.rid).then((blob) => { if (blob) ref.blob = blob; }));
    }));
    await Promise.all(jobs);
    render();
  }
  async function sweepOrphanRefs() {
    const alive = new Set();
    state.cards.forEach((c) => (c.refs || []).forEach((r) => r.rid && alive.add(r.rid)));
    const db = await refDb();
    const keys = await new Promise((resolve, reject) => {
      const tx = db.transaction(REF_STORE, "readonly");
      const r = tx.objectStore(REF_STORE).getAllKeys();
      r.onsuccess = () => resolve(r.result || []); r.onerror = () => reject(r.error);
    });
    await Promise.all(keys.filter((k) => !alive.has(k)).map((k) => refBlobDelete(String(k))));
  }
  function pickRefAudio(card) {
    const input = el("input");
    input.type = "file"; input.accept = "audio/*";
    input.addEventListener("change", async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      if (!AUDIO_EXT_RE.test(file.name)) { toast("参考音频需为 mp3/wav/ogg/m4a/aac/flac/opus", true); return; }
      if (file.size > 10 * 1024 * 1024) { toast("参考音频超过 10MB", true); return; }
      const rid = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
      const blob = file.slice(0, file.size, file.type || "audio/mpeg");
      try { await refBlobPut(rid, blob); } catch (error) { toast(`参考音频保存失败：${error?.message || error}`, true); return; }
      card.refs.push({ name: file.name, rid, size: file.size, blob });
      touch(card); patchCard(card);
    });
    input.click();
  }

  /* ===== 音色选择弹层（预设 / 端点列表 / AI 设计 / 手输） ===== */
  const voiceModal = $("#voiceModal");
  let voiceCard = null;
  let voiceSrc = "preset";
  // AI 设计进行态（跨 paintVoiceBody 重绘存活；切卡重开弹层即复位）
  let design = { cardId: "", busy: false, error: "", result: null };
  function resetDesign() {
    if (design.ctrl) design.ctrl.abort();
    if (design.beat) { clearInterval(design.beat); design.beat = null; }
    design = { cardId: "", busy: false, error: "", result: null };
  }
  function setVoiceSrc(src) {
    voiceSrc = src;
    voiceModal.querySelectorAll("#voiceSource button").forEach((b) => b.classList.toggle("is-active", b.dataset.src === src));
    if (src === "remote" && !state.remoteLoading && state.remoteVoices === null) void loadRemoteVoices();
    if (src !== "design") design.cardId = ""; // 离 tab 即弃进行态结果（不落卡的东西）
    paintVoiceBody();
  }
  voiceModal.querySelectorAll("#voiceSource button").forEach((b) => b.addEventListener("click", () => setVoiceSrc(b.dataset.src)));
  // 卡→生效配置（空 profileId＝跟随启用卡，同合成侧口径）
  function profileForCard(card) {
    return state.profiles.find((p) => p.id === ((card && card.profileId) || state.activeId)) || null;
  }
  const isMiniMaxProfile = (p) => !!p && /minimax|openlux/i.test(String(p.baseUrl || ""));
  const isQwenProfile = (p) => !!p && /qianwenaiapi|dashscope|aliyuncs/i.test(String(p.baseUrl || ""));
  // tab 不适配当前配置时的说明 + 一键切「手输」
  function tabNotice(host, text, goManual) {
    host.appendChild(el("p", "voice-empty", text));
    if (goManual) {
      const b = el("button", "ghost-btn", "去「手输」填音色 ID");
      b.type = "button";
      b.addEventListener("click", () => setVoiceSrc("manual"));
      host.appendChild(b);
    }
  }
  // 千问音色表：system＝各模型系统音色，basic＝3.0 系列 597 条复刻基础音色（ID＝<模型名>-<后缀>）
  function qwenLabel(v) {
    return [v.name || v.voice, v.trait, v.gender && (v.gender + (v.age ? "·" + String(v.age).replace(/[^0-9]/g, "") + "岁" : ""))].filter(Boolean).join(" ");
  }
  async function loadQwenVoices() {
    if (state.qwen || state.qwenLoading) return;
    state.qwenLoading = true;
    try {
      const resp = await fetch("assets/qwen-voices.json");
      state.qwen = resp.ok ? await resp.json() : null;
    } catch (_) {
      state.qwen = null;
    }
    state.qwenLoading = false;
    if (!voiceModal.hidden && voiceSrc === "preset") paintVoiceBody();
  }
  function qwenVoiceGroups(model) {
    const t = state.qwen;
    if (!t) return { system: [], basic: [] };
    const m = String(model || "").trim();
    const keys = Object.keys(t.system || {});
    const hit = keys.includes(m) ? m : (keys.find((k) => k === m || m.startsWith(k) || k.startsWith(m)) || "");
    return { system: t.system[hit] || [], basic: (t.basic || {})[hit] || (t.basic || {})["qwen-audio-3.0-tts-plus"] || [] };
  }
  function paintQwenPreset(host) {
    const card = voiceCard;
    const model = card.model || (profileForCard(card) || {}).voiceModel || "";
    const { system, basic } = qwenVoiceGroups(model);
    if (!system.length && !basic.length) {
      tabNotice(host, `千问音色表里没有模型「${model || "未选"}」的条目（表按 qwen-audio-3.0-tts-plus/flash、qwen-audio-4-tts 收录）。音色名到平台文档《Qwen-Audio-TTS 音色列表》查后手输。`, true);
      return;
    }
    const search = el("input", "voice-search");
    search.type = "search";
    search.placeholder = `搜千问音色（${system.length} 系统 + ${basic.length} 基础，按名称/特质/场景，如「男」「客服」「童声」）…`;
    const list = el("div", "voice-grid");
    const CAP = 120;
    let basicOn = null; // null＝跟随关键词，true/false＝手动展开/收起
    let basicShown = CAP;
    const paint = () => {
      const q = search.value.trim().toLowerCase();
      const showBasic = basicOn === null ? !!q : basicOn;
      const match = (v) => !q || [v.name, v.trait, v.scene, v.gender, v.voice].join(" ").toLowerCase().includes(q);
      const sys = system.filter(match);
      const basAll = showBasic ? basic.filter(match) : [];
      const bas = basAll.slice(0, basicShown);
      list.replaceChildren();
      const add = (title, arr) => {
        if (!arr.length) return;
        list.appendChild(el("p", "voice-empty", title));
        arr.forEach((v) => list.appendChild(voiceItem(v.voice, qwenLabel(v))));
      };
      add("系统音色", sys);
      const btn = el("button", "ghost-btn", showBasic ? "收起基础音色" : `浏览 ${basic.length} 条基础音色`);
      btn.type = "button";
      btn.addEventListener("click", () => { basicOn = !showBasic; basicShown = CAP; paint(); list.scrollIntoView({ block: "nearest" }); });
      if (basic.length) list.appendChild(btn);
      if (showBasic) {
        add(`基础音色（已显 ${bas.length} / 命中 ${basAll.length}）`, bas);
        if (bas.length < basAll.length) {
          const more = el("button", "ghost-btn", `再显示 ${Math.min(CAP, basAll.length - bas.length)} 条${q ? "" : "（或输入关键词缩小）"}`);
          more.type = "button";
          more.addEventListener("click", () => { basicShown += CAP; paint(); });
          list.appendChild(more);
        }
      }
      if (!sys.length && !bas.length) list.appendChild(el("p", "voice-empty", "没有匹配的千问音色。"));
    };
    search.addEventListener("input", () => { basicOn = null; basicShown = CAP; paint(); });
    host.append(search, list);
    paint();
  }
  function openVoiceModal(card) {
    voiceCard = card;
    if (design.cardId !== card.id) resetDesign();
    $("#voiceTitle").textContent = "选择音色 · " + (card.title || D().autoTitle(card));
    voiceModal.hidden = false;
    const prof = profileForCard(card);
    let inTable = !!card.voiceId && PRESET_VOICES.some((v) => v.value === card.voiceId);
    if (!inTable && state.qwen) {
      const g = qwenVoiceGroups(card.model || (prof && prof.voiceModel) || "");
      inTable = g.system.some((v) => v.voice === card.voiceId) || g.basic.some((v) => v.voice === card.voiceId);
    }
    const manual = !!card.voiceId && !inTable;
    // 非 MiniMax 且非千问网关：预设表多半无效，默认落「手输」
    setVoiceSrc(manual || (!isMiniMaxProfile(prof) && !isQwenProfile(prof)) ? "manual" : "preset");
  }
  function paintVoiceBody() {
    const host = $("#voiceBody");
    host.replaceChildren();
    if (!voiceCard) return;
    if (voiceSrc === "manual") {
      const row = el("div", "manual-row");
      const inp = el("input");
      inp.type = "text"; inp.value = voiceCard.voiceId || "";
      inp.placeholder = "TTS 音色 ID（MiniMax male-qn-qingse / OpenAI alloy / 千问 longanlingxin 或 模型名-后缀）";
      const ok = el("button", "ghost-btn", "应用");
      ok.type = "button";
      const apply = () => {
        const v = inp.value.trim();
        if (!v) { toast("音色 ID 不能为空", true); return; }
        voiceCard.voiceId = v; touch(voiceCard); patchCard(voiceCard);
        voiceModal.hidden = true; voiceCard = null;
        toast("已应用音色 ID");
      };
      ok.addEventListener("click", apply);
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter") apply(); });
      row.append(inp, ok);
      host.appendChild(row);
      host.appendChild(el("p", "voice-empty", "手输的 ID 会原样送当前协议；MiniMax 系统音色与 Gemini/OpenAI 音色名互不通用，协议层拿不准时回落该协议默认音色。"));
      window.setTimeout(() => inp.focus(), 50);
      return;
    }
    if (voiceSrc === "remote") {
      if (state.remoteLoading) { host.appendChild(el("p", "voice-empty", "正在读取端点音色列表…")); return; }
      if (!state.remoteVoices || !state.remoteVoices.length) {
        host.appendChild(el("p", "voice-empty", "当前语音配置没有可用的「列音色」端点（仅 ElevenLabs/OpenAI 风格接口返回）。"));
        const btn = el("button", "ghost-btn", "重新尝试读取");
        btn.type = "button";
        btn.addEventListener("click", () => void loadRemoteVoices());
        host.appendChild(btn);
        return;
      }
      const grid = el("div", "voice-grid");
      state.remoteVoices.forEach((v) => grid.appendChild(voiceItem(v.id, v.name || v.id)));
      host.appendChild(grid);
      return;
    }
    if (voiceSrc === "design") {
      const prof = profileForCard(voiceCard);
      if (isQwenProfile(prof)) {
        tabNotice(host, "官方文档说 qwen-audio 支持音色复刻/设计——那是「百炼按量」的 qwen-voice-enrollment 模型。你这把 Token Plan key 的模型清单（实测 25 个）里没有注册类模型，create_voice 各路径全 404，造不了新音色 ID。要真造：在 设置→API 设置 加一把百炼按量 sk- key（北京地域）。本套餐下换语气/年龄/方言用卡上「指令」框（实测生效），挑现成音色去「预设」599 条。", true);
        return;
      }
      if (!isMiniMaxProfile(prof)) {
        tabNotice(host, `「AI 设计」走 MiniMax voice_design 端点，当前配置「${(prof && (prof.name || prof.id)) || "未配置"}」不支持。音色请改用 手输。`, true);
        return;
      }
      paintDesignBody(host);
      return;
    }
    if (voiceSrc === "preset") {
      const prof = profileForCard(voiceCard);
      if (isQwenProfile(prof)) {
        if (!state.qwen && !state.qwenLoading) loadQwenVoices();
        if (state.qwenLoading) { host.appendChild(el("p", "voice-empty", "正在加载千问音色表…")); return; }
        paintQwenPreset(host);
        return;
      }
      if (!isMiniMaxProfile(prof)) {
        tabNotice(host, "预设音色表是 MiniMax 系统音色，当前配置不是 MiniMax 网关，多半无效；请改用 手输/端点列表。", true);
        return;
      }
    }
    // preset：搜索 + 分组（男/女/英）
    const search = el("input", "voice-search");
    search.type = "search"; search.placeholder = "搜预设音色…";
    const list = el("div", "voice-grid");
    const paint = () => {
      const q = search.value.trim().toLowerCase();
      list.replaceChildren();
      PRESET_VOICES.filter((v) => !q || v.label.toLowerCase().includes(q) || v.value.toLowerCase().includes(q))
        .forEach((v) => list.appendChild(voiceItem(v.value, v.label)));
      if (!list.children.length) list.appendChild(el("p", "voice-empty", "没有匹配的预设。"));
    };
    search.addEventListener("input", paint);
    host.append(search, list);
    paint();
  }
  function voiceItem(value, label) {
    const b = el("button", "voice-item" + (voiceCard && voiceCard.voiceId === value ? " is-active" : ""));
    b.type = "button";
    b.appendChild(el("span", "vi-name", label));
    b.appendChild(el("span", "vi-id", value));
    b.addEventListener("click", () => {
      if (!voiceCard) return;
      voiceCard.voiceId = value; touch(voiceCard); patchCard(voiceCard);
      voiceModal.hidden = true; voiceCard = null;
      toast("已选音色：" + label);
    });
    return b;
  }
  async function loadRemoteVoices() {
    state.remoteLoading = true;
    paintVoiceBody();
    try {
      state.remoteVoices = await T().listRemoteVoices(voiceCard?.profileId || state.activeId);
    } catch (_) {
      state.remoteVoices = [];
    }
    state.remoteLoading = false;
    if (!voiceModal.hidden) paintVoiceBody();
  }
  $("#voiceClose").addEventListener("click", () => { voiceModal.hidden = true; voiceCard = null; if (design.busy) resetDesign(); });

  /* ===== AI 设计 tab：文字描述 → voice_design → 预览试听 → 采用到卡 ===== */
  function paintDesignBody(host) {
    const card = voiceCard;
    if (!card) return;
    if (design.cardId !== card.id) design = { cardId: card.id, busy: false, error: "", result: null, prompt: card.designPrompt || D().designPrompt(card) };
    host.appendChild(el("p", "voice-empty", "用一句话描述想要的人声（性别、年龄、音色气质），MiniMax voice_design 生成全新音色 ID 与预览。需语音 Key 已开通「MiniMax-Voice-Design」模型。"));

    const box = el("textarea", "design-prompt");
    box.rows = 3;
    box.placeholder = "如：二十五六岁女性，音色清冷疏离，语速偏慢，带书卷气，适合古风仙子";
    box.value = design.prompt || "";
    box.addEventListener("input", () => { design.prompt = box.value; card.designPrompt = box.value; touch(card); });
    host.appendChild(box);

    const pRow = el("div", "design-preview-row");
    pRow.appendChild(el("label", "design-lbl", "预览台词"));
    const pv = el("input");
    pv.type = "text";
    pv.value = card.designPreview || card.sampleText || "山月不知心里事，水风空落眼前花。";
    pv.placeholder = "生成音色时念这句试听";
    pv.addEventListener("input", () => { card.designPreview = pv.value; touch(card); });
    pRow.appendChild(pv);
    host.appendChild(pRow);

    const acts = el("div", "design-acts");
    const gen = el("button", "btn-gen", design.busy ? "设计中…" : "生成音色");
    gen.type = "button";
    if (design.busy) gen.disabled = true;
    gen.addEventListener("click", () => void runDesign(card, design.prompt, pv.value));
    acts.appendChild(gen);
    host.appendChild(acts);

    if (design.error) host.appendChild(el("p", "design-err", design.error));

    if (design.result) {
      const res = el("div", "design-result");
      const idRow = el("div", "dr-id");
      idRow.appendChild(el("span", "dr-lbl", "新音色 ID"));
      idRow.appendChild(el("code", null, design.result.voiceId));
      res.appendChild(idRow);
      if (design.result.blob) {
        const audio = el("audio", "dr-audio");
        audio.controls = true;
        audio.src = URL.createObjectURL(design.result.blob);
        res.appendChild(audio);
      } else {
        res.appendChild(el("p", "design-err", "网关没回预览音频，可直接「采用」后在卡上试听。"));
      }
      const use = el("button", "btn-gen", "采用到卡");
      use.type = "button";
      use.addEventListener("click", () => {
        const vid = design.result.voiceId;
        card.voiceId = vid;
        card.design = true; card.clone = false;
        touch(card); patchCard(card);
        voiceModal.hidden = true; voiceCard = null; resetDesign();
        toast("已采用 AI 设计音色：" + vid);
      });
      res.appendChild(use);
      host.appendChild(res);
    }
    if (design.busy) {
      const st = el("div", "design-acts");
      const stopBtn = el("button", "btn-ghost", "停止");
      stopBtn.type = "button";
      stopBtn.addEventListener("click", () => design.ctrl && design.ctrl.abort());
      st.appendChild(stopBtn);
      host.appendChild(st);
    }
  }
  async function runDesign(card, prompt, previewText) {
    if (design.busy) return;
    design.busy = true; design.error = ""; design.result = null;
    design.ctrl = new AbortController();
    paintVoiceBody();
    const jobId = JOBS().start({
      module: "voice", work: card.id, segNo: -1,
      label: `${card.title || D().autoTitle(card)} · AI 设计`, status: "running",
      meta: { backend: "voice_design", wf: "", file: "" },
    });
    design.beat = setInterval(() => JOBS().beat(jobId), 2000);
    try {
      const res = await T().designVoice({
        profileId: card.profileId || "", prompt, previewText,
        voiceId: slugVoiceId(card.title || D().autoTitle(card)),
        signal: design.ctrl.signal,
      });
      design.result = res;
      JOBS().finish(jobId, { note: "voice_id:" + res.voiceId });
    } catch (error) {
      const msg = error?.message || String(error);
      design.error = design.ctrl.signal.aborted ? "已停止。" : msg;
      if (design.ctrl.signal.aborted) JOBS().stopped(jobId, "手动停止");
      else JOBS().fail(jobId, error);
    } finally {
      design.busy = false;
      if (design.beat) { clearInterval(design.beat); design.beat = null; }
      if (!voiceModal.hidden && voiceSrc === "design") paintVoiceBody();
    }
  }
  // 卡名 → MiniMax voice_id 合法 slug（≤40，字母数字下划线）；留空让网关自动分配
  function slugVoiceId(raw) {
    const s = String(raw || "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30);
    return s ? "ms_" + s : "";
  }

  /* ===== 试听文本弹层（常驻节点只绑一次，写当前卡） ===== */
  const sampleModal = $("#sampleModal");
  let sampleCard = null;
  $("#sampleArea").addEventListener("input", () => {
    if (sampleCard) { sampleCard.sampleText = $("#sampleArea").value; try { localStorage.setItem(D().DEFAULT_TEXT_KEY, sampleCard.sampleText); } catch (_) {} touch(sampleCard); }
  });
  function openSampleModal(card) {
    sampleCard = card;
    $("#sampleTitle").textContent = "试听文本 · " + (card.title || D().autoTitle(card));
    $("#sampleArea").value = card.sampleText || "";
    sampleModal.hidden = false;
  }
  $("#sampleClose").addEventListener("click", () => {
    sampleModal.hidden = true;
    const card = sampleCard; sampleCard = null;
    if (card) { touch(card); patchCard(card); }
  });
  $("#sampleCopy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText($("#sampleArea").value); toast("已复制试听文本"); }
    catch (_) { toast("复制失败，请手动全选复制", true); }
  });
  sampleModal.addEventListener("click", (e) => {
    if (e.target !== sampleModal) return;
    sampleModal.hidden = true;
    const card = sampleCard; sampleCard = null;
    if (card) { touch(card); patchCard(card); }
  });

  /* ===== 人物设定弹层（常驻节点绑一次；期2 剧本分析的落点） ===== */
  const personaModal = $("#personaModal");
  let personaCard = null;
  function fillPersonaFields(card) {
    const p = card.persona || {};
    $("#pfGender").value = p.gender || "";
    $("#pfAge").value = p.age || "";
    $("#pfTemp").value = p.temperament || "";
    $("#pfNote").value = p.note || "";
  }
  function readPersonaFields() {
    return {
      gender: $("#pfGender").value,
      age: String($("#pfAge").value).replace(/[^\d\-~～至岁 ]/g, "").trim().slice(0, 16),
      temperament: $("#pfTemp").value.trim().slice(0, 60),
      note: $("#pfNote").value.trim().slice(0, 200),
    };
  }
  function openPersonaModal(card) {
    personaCard = card;
    $("#personaTitle").textContent = "人物设定 · " + (card.title || D().autoTitle(card));
    fillPersonaFields(card);
    personaModal.hidden = false;
    window.setTimeout(() => $("#pfGender").focus(), 40);
  }
  ["#pfGender", "#pfAge", "#pfTemp", "#pfNote"].forEach((sel) => {
    $(sel).addEventListener("input", () => {
      if (personaCard) { personaCard.persona = readPersonaFields(); touch(personaCard); }
    });
  });
  function closePersonaModal() {
    personaModal.hidden = true;
    const card = personaCard; personaCard = null;
    if (card) { touch(card); patchCard(card); void writeRecord(card).catch(() => {}); }
  }
  $("#personaClose").addEventListener("click", closePersonaModal);
  personaModal.addEventListener("click", (e) => { if (e.target === personaModal) closePersonaModal(); });
  $("#personaDesign").addEventListener("click", () => {
    const card = personaCard;
    if (!card) return;
    card.persona = readPersonaFields();
    touch(card);
    personaModal.hidden = true; personaCard = null;
    patchCard(card);
    openVoiceModal(card);
    setVoiceSrc("design"); // 带人设直接进 AI 设计
  });

  /* ===== 页内轻输入（项目名等；原生 prompt 在 iframe 会被吞） ===== */
  $("#inputOk").addEventListener("click", () => settleInput(true));
  $("#inputCancel").addEventListener("click", () => settleInput(false));
  $("#inputModal").addEventListener("click", (e) => { if (e.target === $("#inputModal")) settleInput(false); });
  $("#inputBox").addEventListener("keydown", (e) => {
    if (e.key === "Enter") settleInput(true);
    else if (e.key === "Escape") settleInput(false);
  });

  /* ===== 页内确认弹层 ===== */
  const confirmModal = $("#confirmModal");
  let confirmResolve = null;
  function askConfirm(title, text, yesLabel) {
    return new Promise((resolve) => {
      $("#confirmTitle").textContent = title;
      $("#confirmText").textContent = text;
      $("#confirmYes").textContent = yesLabel || "删除";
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
  confirmModal.addEventListener("click", (e) => { if (e.target === confirmModal) settleConfirm(false); });

  /* ===== 生成链路 ===== */
  async function runCard(card) {
    if (running.has(card.id)) return;
    const ctrl = new AbortController();
    running.set(card.id, { ctrl, jobIds: new Set() });
    startBeat();
    const slotIndex = card.clips.push({ status: "pending", file: "", saved: false, error: "", format: "mp3", params: null, text: String(card.sampleText || "").trim() }) - 1;
    const jobId = await beginJob(card, slotIndex);
    running.get(card.id).jobIds.add(jobId);
    const J = JOBS();
    card.status = "running"; card.error = ""; card.stageNote = "合成中…";
    touch(card); patchCard(card);
    const im = card.clips[slotIndex];
    const isComfy = card.backend === "comfy";
    try {
      const profile = state.profiles.find((p) => p.id === (card.profileId || state.activeId)) || null;
      const res = isComfy
        ? await genOneComfy(card, jobId, ctrl.signal)
        : await synthesizeApi(card, jobId, ctrl.signal);
      const taken = (card.clips || []).map((c) => c.file);
      im.format = res.format;
      im.file = D().nextClipName(taken, "voice", D().extFromFormat(res.format));
      im.blob = res.blob;
      im.url = URL.createObjectURL(res.blob);
      im.status = "done";
      if (isComfy) {
        im.params = { backend: "comfy", wf: D().wfBaseName(card.workflowPath), machine: res.backendName || "ComfyUI",
          noSlot: !!res.refNoSlot, promptOff: res.promptInjected === false,
          edits: Object.keys(card.edits || {}).reduce((n, k) => n + Object.keys(card.edits[k] || {}).length, 0), format: res.format };
      } else {
        im.params = { model: card.model || (profile && profile.voiceModel) || "默认", voice: card.voiceId, speed: card.speed || "1", vol: card.vol || "1", pitch: card.pitch || "0", emotion: card.emotion || "", instruction: card.instruction || "", format: res.format };
      }
      if (!card.starred) card.starred = im.file; // 首版默认转正样本，后续手动换
      if (state.root.granted) {
        J.stage(jobId, "save");
        try { await writeClip(card, im); } catch (error) { im.saveError = error?.message || String(error); }
      }
      // 落盘成功后才删 ComfyUI 输出目录原件（存盘抛错＝原件保留，别丢唯一一份）
      if (isComfy && im.saved && res.comfySource && comfyTakeover) takeOverComfySource(res.comfySource);
      J.finish(jobId, { file: im.file, note: isComfy ? `wf:${D().wfBaseName(card.workflowPath)}` : `voice:${card.voiceId}` });
      await writeRecord(card).catch(() => {});
    } catch (error) {
      if (ctrl.signal.aborted) {
        im.status = "stopped"; card.status = "stopped";
        J.stopped(jobId, "手动停止");
      } else {
        im.status = "failed"; im.error = error?.message || String(error);
        card.status = "failed"; card.error = im.error;
        J.fail(jobId, error);
      }
      if (!card.clips.some((c) => c.status === "done")) card.starred = "";
    } finally {
      running.delete(card.id);
      card.stageNote = "";
      touch(card); patchCard(card);
      if (!running.size) stopBeat();
    }
  }
  async function beginJob(card, segNo) {
    const J = JOBS();
    const title = card.title || D().autoTitle(card);
    const open = J.findOpen("voice", card.id, segNo);
    if (open && (open.status === "queued" || open.status === "running")) { J.reopen(open.id); return open.id; }
    const isComfy = card.backend === "comfy";
    return J.start({
      module: "voice", work: card.id, segNo,
      label: `${title} #${segNo + 1}`, status: "queued",
      meta: { backend: isComfy ? "ComfyUI" : "TTS", wf: isComfy ? (card.workflowPath || "") : (card.voiceId || ""), file: "" },
    });
  }
  // API 后端：三协议试听（原 runCard 内联段原样抽出，零行为改）
  async function synthesizeApi(card, jobId, signal) {
    const J = JOBS();
    J.stage(jobId, "run", card.model || "默认模型");
    const res = await T().synthesize({
      profileId: card.profileId || "", model: card.model || "", voice: card.voiceId || "",
      text: card.sampleText,
      speed: card.speed === "" ? 1 : Number(card.speed),
      vol: card.vol === "" ? 1 : Number(card.vol),
      pitch: card.pitch === "" ? 0 : Number(card.pitch),
      emotion: card.emotion || "",
      instruction: card.instruction || "",
      sampleRate: card.sampleRate === "" ? 24000 : Number(card.sampleRate),
      signal,
    });
    return { blob: res.blob, format: res.format };
  }
  // ComfyUI 后端：管道全在 story-img.generateAudioComfy（钉机/读盘/注入/提交/轮询/取回）
  async function genOneComfy(card, jobId, signal) {
    const I = IMG();
    if (!I || !I.generateAudioComfy) throw new Error("ComfyUI 复用层未加载，请刷新页面。");
    const J = JOBS();
    if (!card.offSeeded) { // 没开过参数层＝没播种过关组清单：空 offGroups convert 会错误救活静音组
      try {
        const g = await I.comfyWorkflowGroups(card.workflowPath);
        card.offGroups = Array.isArray(g.seed) ? g.seed.slice() : [];
        card.offSeeded = true;
        touch(card);
      } catch (_) { /* 播种失败按原样生成，别拦 */ }
    }
    const withBlob = (card.refs || []).filter((r) => r.blob);
    const lost = (card.refs || []).length - withBlob.length;
    if (card.refs && card.refs.length && !withBlob.length) throw new Error("参考音频已失效（重开页未回填），请重新上传后再试。");
    if (lost) toast(`${lost} 条参考音频不在本机，本次只喂其余 ${withBlob.length} 条`, true);
    if (withBlob.length) J.stage(jobId, "upload", `参考音频 ×${withBlob.length}`);
    J.stage(jobId, "submit");
    card.stageNote = "ComfyUI 合成中…"; patchCard(card);
    const res = await I.generateAudioComfy({
      prompt: String(card.sampleText || "").trim(),
      workflowPath: card.workflowPath,
      paramEdits: Object.keys(card.edits || {}).length ? card.edits : null,
      offGroups: card.offGroups || [],
      authoritative: card.auth !== false,
      refs: withBlob.map((r) => ({ blob: r.blob, name: r.name })),
      backend: "auto",
      signal,
    });
    J.stage(jobId, "fetch");
    if (!res.promptInjected && String(card.sampleText || "").trim()) {
      toast(withBlob.length ? "工作流没有文本槽，试听词未注入（按参考音频转换出音）" : "工作流没有文本槽，试听词未注入（按工作流原样出音）", true);
    }
    if (res.refNoSlot) toast("这个工作流没有音频输入槽，参考音频未注入", true);
    if (res.refDropped) toast(`参考音频超出槽位，${res.refDropped} 条未注入`, true);
    return res; // {blob, format, backendName, promptInjected, refDropped, refNoSlot, comfySource}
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

  /* ===== 落盘（vroot: 域） ===== */
  function diskRel(card, name) { return D().cardDirRel(state.sub, card) + "/" + name; }
  async function writeClip(card, im) {
    const F = FS();
    const blob = im.blob || (im.url ? await (await fetch(im.url)).blob() : null);
    if (!blob) throw new Error("音频不在内存");
    await F.writeBinary(F.rootRelToken("", "voices"), diskRel(card, im.file), blob, blob.type || "audio/mpeg");
    im.saved = true;
  }
  async function writeRecord(card) {
    if (!state.root.granted) return;
    const F = FS();
    const p = card.persona || {};
    const personaLine = [p.gender, p.age && p.age + "岁", p.temperament, p.note].filter(Boolean).join("，");
    const lines = [
      `# ${card.title || D().autoTitle(card)}`,
      `- 分组：${card.group || D().UNCLASSIFIED}`,
      ...(personaLine ? [`- 人物设定：${personaLine}`] : []),
      ...(card.design ? ["- 音色来源：AI 设计（voice_design）"] : card.clone ? ["- 音色来源：克隆定制"] : []),
      `- 时间：${new Date(card.updatedAt).toLocaleString("zh-CN")}`,
      card.backend === "comfy"
        ? `- 后端：ComfyUI（${card.workflowPath || "未选工作流"}）` + (card.voiceId ? `｜音色备注：${card.voiceId}` : "")
        : `- 后端：语音 API\n- 音色 ID：${card.voiceId}\n- 模型：${card.model || "配置默认"}`,
      `- 正式样本：${card.starred || "（未定）"}`,
      `- 参考音频：${(card.refs || []).map((r) => r.name).join("、") || "无"}`,
      "", "## 试听文本", "", String(card.sampleText || "").trim(), "",
      "## 样本", "",
      ...(card.clips || []).map((im) => `- ${im.file || "（未落盘）"} · ${im.status}${im.file === card.starred ? " · 正式样本" : ""}${im.params ? " · " + paramsText(im.params) : ""}${im.error ? " · " + im.error : ""}`),
    ];
    await F.writeText(F.rootRelToken("", "voices"), diskRel(card, "音色.md"), lines.join("\n"));
  }
  async function diskClipUrl(card, im) {
    if (!im.file || !state.root.granted) return "";
    try {
      const F = FS();
      const blob = await F.readBlob(F.rootRelToken("", "voices"), diskRel(card, im.file));
      im.blob = blob;
      im.url = URL.createObjectURL(blob);
      return im.url;
    } catch (_) { return ""; }
  }
  async function downloadClip(im) {
    let blob = im.blob;
    if (!blob && im.url) { try { blob = await (await fetch(im.url)).blob(); } catch (_) {} }
    if (!blob && detailCard) blob = await diskClipBlob(detailCard, im);
    if (!blob) { toast("这段音频不在本机（未落盘且页面已重开），请重新试听", true); return; }
    const a = el("a");
    a.href = URL.createObjectURL(blob);
    a.download = im.file || "voice.mp3";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  async function diskClipBlob(card, im) {
    if (!im.file || !state.root.granted) return null;
    try { return await FS().readBlob(FS().rootRelToken("", "voices"), diskRel(card, im.file)); } catch (_) { return null; }
  }

  /* ===== 详情弹层：逐段原生播放器 + 星标正式样本 ===== */
  const detailModal = $("#detailModal");
  let detailCard = null;
  async function openDetail(card) {
    stopClipPlay(); // 别让卡上胶囊与详情原生控件双声
    detailCard = card;
    $("#detailTitle").textContent = (card.title || D().autoTitle(card)) + " · 试听记录";
    $("#detailMeta").textContent = card.backend === "comfy"
      ? `后端 ComfyUI｜工作流 ${D().wfBaseName(card.workflowPath) || "未选"}｜正式样本 ${card.starred || "（未定）"}`
      : `音色 ${card.voiceId || "未选"}｜${card.model || "默认模型"}｜配置 ${(state.profiles.find((p) => p.id === (card.profileId || state.activeId)) || {}).name || "当前启用"}｜正式样本 ${card.starred || "（未定）"}`;
    const list = $("#detailList");
    list.replaceChildren();
    card.clips.forEach((im, i) => {
      const row = el("div", "clip-row" + (card.starred === im.file ? " is-starred" : ""));
      const head = el("div", "clip-head");
      head.appendChild(el("span", "grow", im.file || `#${i + 1} ${im.status}`));
      if (card.starred === im.file) { const s = el("span", "clip-star"); s.title = "正式样本"; s.appendChild(svgIcon("s-icon-star")); head.appendChild(s); }
      row.appendChild(head);
      if (im.status === "done") {
        const audio = el("audio", "clip-audio");
        audio.controls = true; audio.preload = "none";
        row.appendChild(audio);
        void clipUrl(card, i).then((url) => { if (url) audio.src = url; else audio.replaceWith(el("p", "clip-params", "音频不在本机（未落盘且内存已清），重新试听可得。")); });
      } else if (im.status === "failed" && im.error) row.appendChild(el("p", "clip-params", im.error));
      if (im.params) row.appendChild(el("p", "clip-params", paramsText(im.params)));
      if (im.text) row.appendChild(el("p", "clip-text", im.text));
      const acts = el("div", "clip-actions");
      if (im.status === "done") {
        const star = el("button", "ghost-btn", card.starred === im.file ? "取消正式" : "设为正式样本");
        star.type = "button";
        star.addEventListener("click", async () => {
          card.starred = card.starred === im.file ? "" : im.file;
          touch(card); patchCard(card); openDetail(card);
          await writeRecord(card).catch(() => {});
        });
        acts.appendChild(star);
        const dl = el("button", "ghost-btn", "下载");
        dl.type = "button"; dl.addEventListener("click", () => downloadClip(im));
        acts.appendChild(dl);
        if (!im.saved && state.root.granted && im.blob) {
          const sv = el("button", "ghost-btn", "存盘");
          sv.type = "button";
          sv.addEventListener("click", async () => {
            try { await writeClip(card, im); touch(card); patchCard(card); sv.textContent = "已存"; sv.disabled = true; await writeRecord(card).catch(() => {}); }
            catch (error) { toast(`落盘失败：${error?.message || error}`, true); }
          });
          acts.appendChild(sv);
        }
        if (im.text && im.text !== (card.sampleText || "").trim()) {
          const reuse = el("button", "ghost-btn", "用这词");
          reuse.type = "button"; reuse.title = "把当次试听文本写回卡片";
          reuse.addEventListener("click", () => {
            card.sampleText = im.text; touch(card); patchCard(card);
            detailModal.hidden = true; detailCard = null;
            openSampleModal(card);
          });
          acts.appendChild(reuse);
        }
      }
      row.appendChild(acts);
      list.appendChild(row);
    });
    $("#detailSaveAll").hidden = !(state.root.granted && card.clips.some((im) => im.status === "done" && !im.saved));
    detailModal.hidden = false;
  }
  $("#detailClose").addEventListener("click", () => { detailModal.hidden = true; detailCard = null; });
  $("#detailSaveAll").addEventListener("click", async () => {
    const card = detailCard;
    if (!card) return;
    for (const im of card.clips) {
      if (im.status === "done" && !im.saved) {
        try { await writeClip(card, im); } catch (error) { toast(`「${im.file}」落盘失败：${error?.message || error}`, true); }
      }
    }
    touch(card); patchCard(card); openDetail(card);
    await writeRecord(card).catch(() => {});
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!confirmModal.hidden) settleConfirm(false);
    else if (!$("#inputModal").hidden) settleInput(false);
    else if (!personaModal.hidden) closePersonaModal();
    else if (!paramsModal.hidden) { paramsModal.hidden = true; paramsCard = null; }
    else if (!sampleModal.hidden) { sampleModal.hidden = true; const c = sampleCard; sampleCard = null; if (c) { touch(c); patchCard(c); } }
    else if (!detailModal.hidden) { detailModal.hidden = true; detailCard = null; }
    else if (!voiceModal.hidden) { voiceModal.hidden = true; voiceCard = null; if (design.busy) resetDesign(); }
  });
  [detailModal, voiceModal].forEach((m) => m.addEventListener("click", (e) => {
    if (e.target !== m) return;
    m.hidden = true;
    if (m === detailModal) detailCard = null;
    else { voiceCard = null; if (design.busy) resetDesign(); }
  }));

  /* ===== ComfyUI 工作流参数弹层（工坊同款简化：无模板白名单/无置顶，flat 列表） ===== */
  const paramsModal = $("#paramsModal");
  let paramsCard = null;
  function openParamsModal(card) {
    const I = IMG();
    if (!I || !I.comfyWorkflowFields) { toast("ComfyUI 复用层未加载，请刷新页面", true); return; }
    paramsCard = card;
    $("#paramsTitle").textContent = "工作流参数 · " + (D().wfBaseName(card.workflowPath) || "");
    const host = $("#paramsBody");
    host.replaceChildren(el("span", "opt-label", "参数读取中…"));
    paramsModal.hidden = false;
    void loadParamsInto(card, host);
  }
  $("#paramsClose").addEventListener("click", () => { paramsModal.hidden = true; paramsCard = null; });
  paramsModal.addEventListener("click", (e) => { if (e.target === paramsModal) { paramsModal.hidden = true; paramsCard = null; } });
  $("#paramsClear").addEventListener("click", () => { // 只回参数默认，分组开关不动（工坊同款）
    const card = paramsCard;
    if (!card) return;
    card.edits = {};
    touch(card);
    const host = $("#paramsBody");
    host.replaceChildren();
    void loadParamsInto(card, host);
    toast("已清除本卡参数覆写");
  });
  async function loadParamsInto(card, host) {
    const I = IMG();
    try {
      let groups = [], seed = null;
      try {
        const g = await I.comfyWorkflowGroups(card.workflowPath);
        groups = g.groups || []; seed = Array.isArray(g.seed) ? g.seed : null;
      } catch (_) { groups = []; seed = null; }
      if (!card.offSeeded && seed) { card.offGroups = seed.slice(); card.offSeeded = true; touch(card); }
      const fields = await I.comfyWorkflowFields(card.workflowPath, card.offGroups || []);
      paintParams(card, host, groups, seed, fields);
    } catch (error) {
      host.replaceChildren();
      host.appendChild(el("span", "wp-err", `参数读取失败：${error?.message || error}`));
    }
  }
  // 纯重绘只走改值；分组开关改字段集走 loadParamsInto（工坊同口径）
  function paintParams(card, host, groups, seed, fieldsList) {
    host.replaceChildren();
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
          touch(card);
          void loadParamsInto(card, host);
        });
        pills.appendChild(b);
      });
      const rst = el("button", "ws-group ws-group-reset", "重置");
      rst.type = "button";
      rst.title = "恢复该工作流文件自带的分组启用/旁路状态";
      rst.addEventListener("click", () => {
        card.offGroups = Array.isArray(seed) ? seed.slice() : [];
        touch(card);
        void loadParamsInto(card, host);
      });
      pills.appendChild(rst);
      row.appendChild(pills);
      host.appendChild(row);
    }
    const auth = el("label", "ws-auth");
    auth.title = "开：清掉工作流自带的多余音频节点与烧死的文本模板，只认本次实际传入的参考音频/试听词。关：完全按工作流原样生成。";
    const chk = document.createElement("input");
    chk.type = "checkbox"; chk.checked = card.auth !== false;
    chk.addEventListener("change", () => { card.auth = chk.checked; touch(card); });
    auth.append(chk, el("span", null, "以传入素材为准"), el("span", "opt-label", "清理工作流自带媒体/文本模板"));
    host.appendChild(auth);
    if (!fieldsList.length) {
      host.appendChild(el("span", "opt-label", card.offGroups.length ? `已关 ${card.offGroups.length} 组` : "该工作流没有可覆写的参数"));
      return;
    }
    host.appendChild(el("div", "wp-note", `共 ${fieldsList.length} 项（清空即工作流原值）` + (card.offGroups.length ? `，已关 ${card.offGroups.length} 组` : "")));
    // 覆写落卡：空值＝删覆写回落工作流原值
    const commit = (f, val) => {
      card.edits[f.nodeId] = Object.assign({}, card.edits[f.nodeId]);
      if (val === "" || val == null) delete card.edits[f.nodeId][f.key];
      else card.edits[f.nodeId][f.key] = val;
      touch(card);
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
          rnd.title = "换种子再试听才出新版本（种子钉死＝两版相同）";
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
    const grid = el("div", "wp-row");
    fieldsList.forEach((f) => {
      const c = el("div", "wp-cell");
      const cap = el("div", "wp-cap");
      cap.appendChild(el("span", "wp-label", f.label)); // label 可能含组名/文件名＝不可信，textContent
      c.append(cap, control(f));
      grid.appendChild(c);
    });
    host.appendChild(grid);
  }

  /* ===== 卡片增删 ===== */
  async function removeCard(card) {
    const entry = running.get(card.id);
    if (entry) { entry.jobIds.forEach((id) => JOBS().stopped(id, "删卡终止")); entry.ctrl.abort(); running.delete(card.id); if (!running.size) stopBeat(); }
    const ok = await askConfirm("删除音色卡", `删除音色「${card.title || D().autoTitle(card)}」？已落盘的样本保留在存储根，只删本页记录。`, "删除");
    if (!ok) return;
    (card.refs || []).forEach((r) => refBlobDelete(r.rid));
    state.cards = state.cards.filter((c) => c.id !== card.id);
    saveIndex(); render();
  }
  function newCard() {
    const card = D().normalize(D().newCard());
    // 项目优先：选中具体项目时新卡归入该项目，否则回落脚本默认分组
    card.group = (state.group !== "__all__" && state.group !== "__none__") ? state.group
      : (() => { try { return localStorage.getItem(D().GROUP_KEY) || ""; } catch (_) { return ""; } })();
    try { card.sampleText = localStorage.getItem(D().DEFAULT_TEXT_KEY) || ""; } catch (_) {}
    state.cards.unshift(card);
    saveIndex(); render();
    openVoiceModal(card); // 新卡先定音色
  }
  $("#newBtn").addEventListener("click", () => newCard());
  $("#refreshBtn").addEventListener("click", () => { refreshRoot().then(refreshProfiles); refreshComfy(); state.remoteVoices = null; toast("已刷新"); });

  /* ===== 尺寸档 ===== */
  function setupSize() {
    let saved = "standard";
    try { saved = localStorage.getItem(D().SIZE_KEY) || "standard"; } catch (_) {}
    state.size = ["compact", "standard", "large"].includes(saved) ? saved : "standard";
    document.querySelectorAll(".grid-size-btn").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.size === state.size);
      b.addEventListener("click", () => {
        state.size = b.dataset.size;
        try { localStorage.setItem(D().SIZE_KEY, state.size); } catch (_) {}
        document.querySelectorAll(".grid-size-btn").forEach((x) => x.classList.toggle("is-active", x === b));
        render();
      });
    });
  }
  document.addEventListener("change", (e) => {
    if (e.target instanceof HTMLInputElement && e.target.classList.contains("pc-group-input")) {
      try { localStorage.setItem(D().GROUP_KEY, e.target.value.trim()); } catch (_) {}
    }
  }, true);
  const groupDatalist = el("datalist"); groupDatalist.id = "ws-group-datalist"; document.body.appendChild(groupDatalist);
  function syncGroupDatalist() {
    groupDatalist.replaceChildren();
    D().groupsOf(state.cards).forEach((g) => { const op = el("option"); op.value = g; groupDatalist.appendChild(op); });
  }

  /* ===== 配置热更：语音配置 / ComfyUI 池 / 任务键 storage 事件 ===== */
  let configDebounce = null;
  let comfyDebounce = null;
  window.addEventListener("storage", (event) => {
    if (!event.key) return;
    if (event.key === "manshiguang:canvas-comfyui") { // 勾选/换机＝工作流清单可能变，重读就绪态
      clearTimeout(comfyDebounce);
      comfyDebounce = setTimeout(() => { refreshComfy(); }, 400);
      return;
    }
    if (event.key === T().VOICE_PROFILES_KEY || event.key === "manshiguang:canvas-api-profiles" || event.key.startsWith("manshiguang:task-jobs")) {
      clearTimeout(configDebounce);
      configDebounce = setTimeout(() => { refreshRoot().then(refreshProfiles); }, 200);
    }
  });

  /* ===== 队列页重试消费 + 断点回落 ===== */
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
  (async function boot() {
    setupSize();
    state.projects = D().loadProjects();
    state.cards = D().loadCards().map((c) => {
      // 重开页：上轮 running/queued 回落 stopped（owner 已死，台账读侧同口径判「已中断」）
      if (c.status === "running" || c.status === "queued") { c.status = "stopped"; c.error = c.error || "页面重载，任务已中断"; }
      (c.clips || []).forEach((im) => { if (im.status === "pending") im.status = "stopped"; });
      return c;
    });
    saveIndex();
    render();
    await refreshProfiles();
    await hydrateRefs();
    await sweepOrphanRefs().catch(() => {});
    await refreshRoot();
    refreshProfiles();
    void refreshComfy(); // 出音频判定要逐个读流，别拦 boot——就绪后自 render
    drainRetries();
  })().catch((error) => toast(`音色库初始化失败：${error?.message || error}`, true));
})();
