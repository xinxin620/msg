// 工作流模板配置页：编辑 data/wf-templates.json（虚拟模板卡＝多模式各指一个工作流 + 参数白名单）。
// 数字人/工坊下拉读同一文件（story-img.wfTemplates）；本页现场调 comfyWorkflowFields 拉全字段供勾选，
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
    fields: {},          // path -> 字段列表缓存（[] 表示还没拉）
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
    if (!state.sel.t && state.list.length) state.sel = { t: 0, m: 0 };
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

  /* ---- 白名单：现场拉字段勾选；顺序即面板顺序 ---- */
  function renderWhitelist(t, mode) {
    const wrap = el("div", "tpl-wl");
    wrap.appendChild(el("h3", "side-title", `参数白名单 · ${mode.label || "本模式"}`));
    if (!mode.path) { wrap.appendChild(el("p", "tpl-empty", "先给本模式选工作流。")); return wrap; }
    const cached = state.fields[mode.path];
    if (!cached) {
      wrap.appendChild(btn("btn-ghost btn-mini", "读取该工作流的字段", async (e) => {
        e.target.disabled = true;
        try {
          state.fields[mode.path] = await IMG.comfyWorkflowFields(mode.path, []);
          render();
        } catch (err) {
          e.target.disabled = false;
          toast(`读字段失败：${errText(err)}`, true);
        }
      }, "含被旁路组里的字段；数字人弹层里关掉某组时该组参数会暂时隐藏"));
      if (mode.fields.length) wrap.appendChild(el("p", "tpl-warn", `已存 ${mode.fields.length} 项白名单（未拉取字段核对）。`));
      return wrap;
    }
    const byId = new Map(cached.map((f) => [`${f.nodeId}:${f.key}`, f]));
    const picked = mode.fields.filter((s) => byId.has(`${s.nodeId}:${s.key}`));
    const rest = cached.filter((f) => !mode.fields.some((s) => s.nodeId === f.nodeId && s.key === f.key));
    const has = (f) => mode.fields.some((s) => s.nodeId === f.nodeId && s.key === f.key);

    const table = el("div", "wl-table");
    picked.forEach((s, i) => {
      const f = byId.get(`${s.nodeId}:${s.key}`);
      const row = el("div", "wl-row is-on");
      const lab = el("input", "ti-wl-label"); lab.value = s.label || f.label; lab.placeholder = f.label;
      lab.addEventListener("input", () => { s.label = lab.value; markDirty(); });
      row.append(
        btn("wl-act", "✓", () => { mode.fields = mode.fields.filter((x) => !(x.nodeId === s.nodeId && x.key === s.key)); markDirty(); render(); }, "取消勾选（移出白名单）"),
        lab,
        el("code", "wl-id", `${f.classType} #${f.nodeId} · ${f.key}`),
        el("span", "wl-kind", f.kind),
        btn("wl-act", "↑", () => { if (i > 0) { [mode.fields[i - 1], mode.fields[i]] = [mode.fields[i], mode.fields[i - 1]]; markDirty(); render(); } }, "上移"),
        btn("wl-act", "↓", () => { if (i < picked.length - 1) { [mode.fields[i + 1], mode.fields[i]] = [mode.fields[i], mode.fields[i + 1]]; markDirty(); render(); } }, "下移"),
      );
      table.appendChild(row);
    });
    for (const f of rest) {
      const row = el("div", "wl-row");
      row.append(
        btn("wl-act", "＋", () => { mode.fields.push({ nodeId: f.nodeId, key: f.key, label: f.label }); markDirty(); render(); }, "加入白名单"),
        el("span", "wl-name", f.label),
        el("code", "wl-id", `${f.classType} #${f.nodeId} · ${f.key}`),
        el("span", "wl-kind", f.kind),
        el("span", "wl-val", String(f.value ?? "")),
      );
      table.appendChild(row);
    }
    wrap.appendChild(el("p", "tpl-hint", mode.fields.length
      ? `已选 ${mode.fields.length} 项：数字人/工坊参数弹层只露这些（顺序即面板顺序）。`
      : "未勾选任何项＝参数弹层沿用全字段（现状）。"));
    if (mode.fields.some((s) => !byId.has(`${s.nodeId}:${s.key}`))) {
      wrap.appendChild(el("p", "tpl-warn", "有旧白名单项在当前字段列表里已不存在（工作流改过），保存时会保留，注意核对。"));
    }
    wrap.appendChild(table);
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
      try { state.fields[mode.path] = await IMG.comfyWorkflowFields(mode.path, []); render(); } catch (_) { /* 手动点按钮重试 */ }
    }
  }
  boot().catch((e) => { body.replaceChildren(el("p", "tpl-warn", "初始化失败：" + errText(e))); });
})();
