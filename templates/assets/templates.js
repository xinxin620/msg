// 工作流模板配置页：编辑 data/wf-templates.json（虚拟模板卡＝多模式各指一个工作流 + 参数白名单）。
// 数字人/工坊下拉读同一文件（story-img.wfTemplates）；本页现场调 comfyWorkflowFields 拉字段供勾选，
// 取字段口径照抄数字人 loadWfFields（见下 loadFields），两边露的项才一致。
// 保存走 POST /__data/（server.py 白名单含 wf-templates.json，改过 server.py 需重启才收）。
(() => {
  "use strict";

  const IMG = window.__MS_STORY_IMG__;
  const body = document.getElementById("tplBody");
  const toastEl = document.getElementById("tplToast");
  const saveBtn = document.getElementById("saveBtn");
  const refreshBtn = document.getElementById("refreshBtn");

  const state = {
    list: [],            // 模板数组（编辑副本）
    sel: { t: -1, m: 0 },
    wfList: [],          // ComfyUI 全量工作流 {path,name}
    fields: {},          // path -> { all, vis, off, seed }：all＝全字段，vis＝按当前关组可见（弹层默认露的那些），off＝关着的组名，seed＝文件自带
    busy: false,
    dirty: false,
    err: "",
  };

  let toastTimer = null;
  function toast(text, bad) {
    toastEl.textContent = text;
    toastEl.hidden = false;
    toastEl.classList.toggle("is-bad", !!bad);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3200);
  }
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function btn(cls, text, onClick, title) {
    const b = el("button", cls, text);
    b.type = "button";
    if (title) b.title = title;
    b.addEventListener("click", onClick);
    return b;
  }
  function markDirty() { state.dirty = true; }

  function curTpl() { return state.list[state.sel.t] || null; }
  function curMode() { const t = curTpl(); return t && t.modes[state.sel.m] || null; }

  /* ================= 加载 ================= */
  async function loadAll() {
    state.err = "";
    let raw = [];
    try {
      raw = await IMG.wfTemplates(true);
    } catch (e) { state.err = errText(e); }
    state.list = JSON.parse(JSON.stringify(raw || []));
    for (const t of state.list) { t.kind = t.kind === "image" ? "image" : "video"; t.modes = t.modes || []; }
    try {
      const cfg = IMG.comfyConfig();
      if (cfg.ready) state.wfList = await IMG.comfyWorkflowList(cfg.profile);
      else state.err = state.err || (cfg.missing[0] || "ComfyUI 未就绪");
    } catch (e) { state.err = state.err || `工作流列表读取失败：${errText(e)}`; }
    if (state.sel.t < 0 && state.list.length) state.sel = { t: 0, m: 0 };
  }
  function errText(e) { return (e && e.message) || String(e); }

  /* ================= 渲染 ================= */
  function render() {
    body.replaceChildren();
    const aside = el("aside", "tpl-list");
    aside.appendChild(el("h2", "side-title", "模板"));
    state.list.forEach((t, i) => {
      const card = el("button", "tpl-card" + (i === state.sel.t ? " is-sel" : ""));
      card.type = "button";
      card.appendChild(el("strong", null, t.name || "（未命名）"));
      card.appendChild(el("span", "tpl-kind", (t.kind === "image" ? "图片" : "视频") + ` · ${t.modes.length} 模式`));
      card.addEventListener("click", () => { state.sel = { t: i, m: 0 }; render(); });
      aside.appendChild(card);
    });
    aside.appendChild(btn("btn-ghost tpl-add", "＋ 新建模板", () => {
      state.list.push({ id: `t${Date.now().toString(36)}`, name: "新模板", kind: "video", modes: [{ label: "模式1", path: "", fields: [] }] });
      state.sel = { t: state.list.length - 1, m: 0 };
      markDirty(); render();
    }));
    body.appendChild(aside);

    const main = el("section", "tpl-edit");
    const t = curTpl();
    if (!t) {
      main.appendChild(el("p", "tpl-empty", state.list.length ? "选左侧模板。" : "还没有模板：先「新建模板」，把同类工作流挂成模式。"));
      if (state.err) main.appendChild(el("p", "tpl-warn", state.err));
      body.appendChild(main);
      return;
    }

    const head = el("div", "tpl-head");
    const nameIn = el("input", "ti-name"); nameIn.value = t.name; nameIn.placeholder = "模板名（如：动作迁移）";
    nameIn.addEventListener("input", () => { t.name = nameIn.value; markDirty(); });
    const kindSel = el("select", "ti-kind");
    [["video", "视频"], ["image", "图片"]].forEach(([v, label]) => {
      const o = el("option", null, label); o.value = v; if (t.kind === v) o.selected = true; kindSel.appendChild(o);
    });
    kindSel.addEventListener("change", () => { t.kind = kindSel.value; markDirty(); render(); });
    head.append(nameIn, kindSel,
      btn("btn-ghost btn-mini", "删除模板", () => {
        if (!confirm(`删除模板「${t.name}」？数字人/工坊里选它的地方会回落重选。`)) return;
        state.list.splice(state.sel.t, 1); state.sel = { t: state.list.length ? 0 : -1, m: 0 };
        markDirty(); render();
      }, "从 data/wf-templates.json 移除（保存后生效）"));
    main.appendChild(head);

    const mrow = el("div", "tpl-modes");
    mrow.appendChild(el("h3", "side-title", "模式（切模式＝切工作流文件）"));
    t.modes.forEach((m, i) => {
      const row = el("div", "tpl-mode" + (i === state.sel.m ? " is-sel" : ""));
      const lab = el("input", "ti-mode-label"); lab.value = m.label; lab.placeholder = "模式名";
      lab.addEventListener("input", () => { m.label = lab.value; markDirty(); });
      const wsel = el("select", "ti-mode-wf");
      const ph = el("option", null, "（选工作流）"); ph.value = ""; wsel.appendChild(ph);
      for (const w of state.wfList) {
        const o = el("option", null, w.name); o.value = w.path; wsel.appendChild(o);
      }
      if (m.path && !state.wfList.some((w) => w.path === m.path)) {
        const o = el("option", null, `⚠ ${m.path.split("/").pop() || m.path}（列表里没有）`); o.value = m.path; wsel.appendChild(o);
      }
      wsel.value = m.path || "";
      wsel.addEventListener("change", () => { m.path = wsel.value; markDirty(); render(); });
      row.append(lab, wsel,
        btn("btn-ghost btn-mini", "×", () => {
          t.modes.splice(i, 1); state.sel.m = Math.min(state.sel.m, Math.max(0, t.modes.length - 1));
          markDirty(); render();
        }, "删掉本模式"));
      row.addEventListener("click", (e) => { if (e.target === row) { state.sel.m = i; render(); } });
      mrow.appendChild(row);
    });
    mrow.appendChild(btn("btn-ghost btn-mini", "＋ 加模式", () => {
      t.modes.push({ label: `模式${t.modes.length + 1}`, path: "", fields: [] });
      state.sel.m = t.modes.length - 1; markDirty(); render();
    }));
    main.appendChild(mrow);

    const mode = curMode();
    if (mode) main.appendChild(renderWhitelist(t, mode));
    body.appendChild(main);
  }

  /* ---- 白名单：现场拉字段勾选；顺序即面板顺序；网格与图片工坊「全部参数」同口径 ---- */
  function fieldControl(f) { // 只读展示工作流默认值（模板只配白名单，不改参数值）
    const box = el("div", "wp-param");
    const v = f.value;
    if (f.kind === "combo" && f.options) {
      const sel = el("select", "wp-input");
      f.options.forEach((o) => { const op = el("option"); op.value = String(o); op.textContent = String(o); sel.appendChild(op); });
      sel.value = String(v ?? "");
      sel.disabled = true;
      box.appendChild(sel);
    } else if (f.kind === "range") {
      const rng = el("input", "wp-rng"); rng.type = "range"; rng.disabled = true;
      const num = el("input", "wp-input wp-num"); num.type = "number"; num.step = "any"; num.disabled = true;
      if (f.min != null) { rng.min = String(f.min); num.min = String(f.min); }
      if (f.max != null) { rng.max = String(f.max); num.max = String(f.max); }
      if (f.step != null) rng.step = String(f.step);
      rng.value = String(v ?? ""); num.value = v == null ? "" : String(v);
      box.append(rng, num);
    } else if (f.kind === "bool") {
      const c2 = document.createElement("input"); c2.type = "checkbox"; c2.className = "wp-check"; c2.checked = !!v; c2.disabled = true;
      box.appendChild(c2);
    } else if (f.kind === "text") {
      const inp = el("input", "wp-input"); inp.type = "text"; inp.value = String(v ?? ""); inp.disabled = true;
      box.appendChild(inp);
    } else {
      const num = el("input", "wp-input"); num.type = "number"; num.step = "any"; num.disabled = true;
      if (f.min != null) num.min = String(f.min);
      if (f.max != null) num.max = String(f.max);
      num.value = v == null ? "" : String(v);
      box.appendChild(num);
      if (f.seed) {
        const rnd = el("button", "wp-rand", "随机");
        rnd.type = "button"; rnd.disabled = true;
        box.appendChild(rnd);
      }
    }
    return box;
  }
  /* 取字段：与数字人 loadWfFields 同口径（motion.js:1856）——先定该流「当前关着哪些组」再拉字段。
     再带它拉字段。关掉的组不进 prompt，其参数在弹层里本就不露；本页把这类项收进「关闭分组」折叠区，
     勾了也能在弹层里靠开组取到，避免「这里能勾、弹层看不见」。 */
  // 分组开关优先用各页记忆的本地产物（同源 localStorage，键名见 docs/keys.md），没记录才回落文件自带态。
  // 否则文件里默认静音、用户早已手动启用的组（尺寸/模型…）会被折进折叠区，看着像「参数丢了」。
  // 工坊的关组存在卡片数据里（workshop.js:455），非 localStorage，这里取不到。
  const OFF_LS_KEYS = [
    "manshiguang:motion:offgroups",
    "manshiguang:story:video-comfy-offgroups",
    "manshiguang:story:confirm-comfy-offgroups",
  ];
  function localOff(path) {
    for (const k of OFF_LS_KEYS) {
      try {
        const o = JSON.parse(localStorage.getItem(k) || "{}");
        if (Array.isArray(o[path])) return o[path]; // 有记录就用（含空数组＝全开）
      } catch (_) { /* 坏 JSON 当没记录 */ }
    }
    return null;
  }
  async function loadFields(path) {
    const g = await IMG.comfyWorkflowGroups(path);
    const seed = Array.isArray(g.seed) ? g.seed : [];
    const off = localOff(path) || seed;
    const vis = await IMG.comfyWorkflowFields(path, off);
    let all = vis;
    if (off.length) all = await IMG.comfyWorkflowFields(path, []); // 只有存在旁路组才多拉一次全量
    return { all, vis, off, seed, groups: g.groups || [] };
  }
  const isIn = (list, f) => list.some((x) => x.nodeId === f.nodeId && x.key === f.key);
  let bypassWasOpen = false; // 「旁路组里的字段」折叠态（重绘后保持）
  function renderWhitelist(t, mode) {
    const wrap = el("div", "tpl-wl");
    wrap.appendChild(el("h3", "side-title", `参数白名单 · ${mode.label || "本模式"}`));
    if (!mode.path) { wrap.appendChild(el("p", "tpl-empty", "先给本模式选工作流。")); return wrap; }
    const cached = state.fields[mode.path];
    if (!cached) {
      wrap.appendChild(btn("btn-ghost btn-mini", "读取该工作流的字段", async (e) => {
        e.target.disabled = true;
        try {
          state.fields[mode.path] = await loadFields(mode.path);
          render();
        } catch (err) {
          e.target.disabled = false;
          toast(`读字段失败：${errText(err)}`, true);
        }
      }, "与数字人「全部参数」同口径：分组开关沿用数字人/导演台记忆的本地产物，没记录才按工作流文件自带态"));
      if (mode.fields.length) wrap.appendChild(el("p", "tpl-warn", `已存 ${mode.fields.length} 项白名单（未拉取字段核对）。`));
      return wrap;
    }
    const visSet = new Set(cached.vis.map((f) => `${f.nodeId}:${f.key}`));
    const byId = new Map(cached.all.map((f) => [`${f.nodeId}:${f.key}`, f]));
    const picked = mode.fields.map((s, idx) => ({ s, idx, f: byId.get(`${s.nodeId}:${s.key}`) })).filter((x) => x.f);
    const rest = cached.vis.filter((f) => !isIn(mode.fields, f));
    const bypassed = cached.all.filter((f) => !visSet.has(`${f.nodeId}:${f.key}`) && !isIn(mode.fields, f));

    wrap.appendChild(el("p", "tpl-hint",
      `弹层可见 ${cached.vis.length} 项（共 ${cached.all.length} 项），已选 ${mode.fields.length} 项：`
      + "数字人/工坊参数弹层只露已选（顺序即面板顺序；不勾＝沿用全字段）。"));
    if (mode.fields.some((s) => !byId.has(`${s.nodeId}:${s.key}`))) {
      wrap.appendChild(el("p", "tpl-warn", "有旧白名单项在当前字段列表里已不存在（工作流改过），保存时会保留，注意核对。"));
    }
    if (mode.fields.some((s) => !visSet.has(`${s.nodeId}:${s.key}`) && byId.has(`${s.nodeId}:${s.key}`))) {
      wrap.appendChild(el("p", "tpl-warn", "有已选项落在当前关闭的分组里：弹层要先把那个分组打开才会露出来。"));
    }
    const grid = el("div", "wp-row");
    const meta = (f) => {
      const m = el("div", "wl-meta");
      m.append(el("code", "wl-id", `${f.classType} #${f.nodeId} · ${f.key}`), el("span", "wl-kind", f.kind));
      return m;
    };
    const offCell = (host, f) => { // 未选项格（可见区与旁路区共用）
      const c = el("div", "wp-cell");
      const cap = el("div", "wp-cap");
      cap.appendChild(el("span", "wp-label", f.label));
      const act = el("span", "wp-cap-act");
      act.appendChild(btn("wp-pin", "☆ 显示", () => {
        mode.fields.push({ nodeId: f.nodeId, key: f.key, label: f.label });
        markDirty(); render();
      }, "加入白名单（数字人/工坊参数弹层显示此项）"));
      cap.appendChild(act);
      c.append(cap, fieldControl(f), meta(f));
      host.appendChild(c);
    };
    picked.forEach(({ s, idx, f }) => {
      const hidden = !visSet.has(`${f.nodeId}:${f.key}`);
      const c = el("div", "wp-cell is-on" + (hidden ? " is-off" : ""));
      const cap = el("div", "wp-cap");
      const lab = el("input", "ti-wl-label"); lab.value = s.label || f.label; lab.placeholder = f.label;
      lab.title = "点此改展示名（数字人/工坊弹层里显示的名字）";
      lab.addEventListener("input", () => { s.label = lab.value; markDirty(); });
      const act = el("span", "wp-cap-act");
      const up = btn("wp-move", "◀", () => {
        const j = mode.fields.indexOf(s);
        if (j > 0) { [mode.fields[j - 1], mode.fields[j]] = [mode.fields[j], mode.fields[j - 1]]; markDirty(); render(); }
      }, "上移（弹层里更靠前）");
      up.disabled = idx <= 0;
      const down = btn("wp-move", "▶", () => {
        const j = mode.fields.indexOf(s);
        if (j >= 0 && j < mode.fields.length - 1) { [mode.fields[j + 1], mode.fields[j]] = [mode.fields[j], mode.fields[j + 1]]; markDirty(); render(); }
      }, "下移");
      down.disabled = idx >= mode.fields.length - 1;
      act.append(up, down,
        btn("wp-pin is-on", "★", () => {
          mode.fields = mode.fields.filter((x) => !(x.nodeId === s.nodeId && x.key === s.key));
          markDirty(); render();
        }, "已选：点击移出白名单（弹层不再显示）"));
      cap.append(lab, act);
      c.append(cap, fieldControl(f), meta(f));
      if (hidden) c.appendChild(el("span", "wl-offtag", "所在分组当前是关闭的：弹层里先开组才露出"));
      grid.appendChild(c);
    });
    for (const f of rest) offCell(grid, f);
    wrap.appendChild(grid);
    if (bypassed.length) {
      const det = el("details", "wp-bypass");
      det.appendChild(el("summary", null,
        `关闭分组里的字段（${bypassed.length}）· 关掉的组不参与生成，弹层默认不露`
        + (cached.off.length ? `｜已关分组：${cached.off.join("、")}（${localOff(mode.path) ? "沿用本地记忆" : "工作流文件自带"}）` : "")));
      const bg = el("div", "wp-row");
      for (const f of bypassed) offCell(bg, f);
      det.appendChild(bg);
      det.open = bypassWasOpen; // 勾选会整块重绘，折叠态自己记（motion 的 wp-all 同口径）
      det.addEventListener("toggle", () => { bypassWasOpen = det.open; });
      wrap.appendChild(det);
    }
    return wrap;
  }

  /* ================= 保存 ================= */
  async function save() {
    for (const t of state.list) {
      if (!String(t.name || "").trim()) { toast("有模板没名字。", true); return; }
      if (!t.id) t.id = `t${Date.now().toString(36)}`;
      for (const m of t.modes) {
        if (!m.path) { toast(`模板「${t.name}」有模式没选工作流。`, true); return; }
        m.fields = (m.fields || []).filter((s) => s.nodeId && s.key);
      }
    }
    saveBtn.disabled = true;
    try {
      const resp = await fetch("/__data/wf-templates.json", {
        method: "POST", headers: { "Content-Type": "application/json" }, mode: "same-origin",
        body: JSON.stringify(state.list),
      });
      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data?.ok) throw new Error((data && data.error) || `HTTP ${resp.status}`);
      state.dirty = false;
      await IMG.wfTemplates(true); // 刷共享缓存，别的页切回即见新配置
      toast("已保存 data/wf-templates.json");
    } catch (e) {
      const msg = errText(e);
      toast(msg.includes("白名单") ? `${msg}——server.py 的 DATA_ALLOWED_FILES 需含 wf-templates.json 且重启过。` : `保存失败：${msg}`, true);
    } finally { saveBtn.disabled = false; }
  }

  saveBtn.addEventListener("click", () => { save().catch((e) => toast(errText(e), true)); });
  refreshBtn.addEventListener("click", async () => {
    if (state.dirty && !confirm("有未保存改动，重读会丢弃。继续？")) return;
    await loadAll(); render();
  });
  window.addEventListener("beforeunload", (e) => { if (state.dirty) { e.preventDefault(); e.returnValue = ""; } });

  /* ================= 启动 ================= */
  async function boot() {
    if (!IMG) { body.replaceChildren(el("p", "tpl-warn", "story-img.js 没加载，刷新试试。")); return; }
    await loadAll();
    const q = new URLSearchParams(location.search);
    const tplId = q.get("tpl");
    if (tplId) {
      const i = state.list.findIndex((t) => t.id === tplId);
      if (i >= 0) {
        const wf = q.get("wf");
        const m = wf ? state.list[i].modes.findIndex((x) => x.path === wf) : 0;
        state.sel = { t: i, m: m >= 0 ? m : 0 };
      }
    }
    render();
    const mode = curMode();
    if (mode && mode.path && !state.fields[mode.path]) { // 从弹层「编辑本模板」跳来：直接备好字段列表
      try { state.fields[mode.path] = await loadFields(mode.path); render(); } catch (_) { /* 手动点按钮重试 */ }
    }
  }
  boot().catch((e) => { body.replaceChildren(el("p", "tpl-warn", "初始化失败：" + errText(e))); });
})();
