// 工作流模板配置页：编辑 data/wf-templates.json（虚拟模板卡＝多模式各指一个工作流 + 参数白名单）。
// 数字人/工坊下拉读同一文件（story-img.wfTemplates）；本页现场调 comfyWorkflowFields 拉字段供勾选，
// 取字段口径照抄数字人 loadWfFields（见下 loadFields），两边露的项才一致。
// 保存走 POST /__data/（server.py 白名单含 wf-templates.json，改过 server.py 需重启才收）。
(() => {
  "use strict";

  const IMG = window.__MS_STORY_IMG__;
  const KINDS = [["video", "视频"], ["image", "图片"], ["text", "文本"], ["audio", "音频"]];
  const KIND_LABEL = Object.fromEntries(KINDS);
  const body = document.getElementById("tplBody");
  const toastEl = document.getElementById("tplToast");
  const saveBtn = document.getElementById("saveBtn");
  const refreshBtn = document.getElementById("refreshBtn");

  const state = {
    list: [],            // 模板数组（编辑副本）
    sel: { t: -1, m: 0 },
    expanded: {},        // 侧栏树折叠态（模板id -> false＝收起；缺省展开）
    wfList: [],          // 勾选且启用的 ComfyUI 工作流 {path,name}（与各页下拉同口径 comfyCheckedWorkflows）
    fields: {},          // path -> { list, off, seed, groups }：list＝当前开组可见字段（＝弹层露的那些），off＝关着的组名，seed＝文件自带
    busy: false,
    dirty: false,
    err: "",
    auth: true,          // 「以传入素材为准」（motion:auth 同键同义，全局单值）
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
    for (const t of state.list) { t.kind = KINDS.some((k) => k[0] === t.kind) ? t.kind : "video"; t.modes = t.modes || []; }
    try {
      const cfg = IMG.comfyConfig();
      if (cfg.ready) state.wfList = IMG.comfyCheckedWorkflows(cfg.profile);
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
    // 三级树：模板（分区标题）→ 模板名卡片（点击选中并展开/收起）→ 该模板下的模式（＝工作流文件）
    state.list.forEach((t, i) => {
      const open = state.expanded[t.id] !== false;
      const card = el("button", "tpl-card" + (i === state.sel.t ? " is-sel" : ""));
      card.type = "button";
      const ttl = el("div", "tpl-card-ttl");
      ttl.appendChild(el("span", "tpl-caret" + (open ? " is-open" : ""), "▸"));
      ttl.appendChild(el("strong", null, t.name || "（未命名）"));
      card.appendChild(ttl);
      card.appendChild(el("span", "tpl-kind", (KIND_LABEL[t.kind] || "视频") + ` · ${t.modes.length} 模式`));
      card.addEventListener("click", () => {
        if (i === state.sel.t && open) state.expanded[t.id] = false;
        else { state.expanded[t.id] = true; state.sel = { t: i, m: state.sel.t === i ? state.sel.m : 0 }; }
        render();
      });
      aside.appendChild(card);
      if (open && t.modes.length) {
        const kids = el("div", "tpl-kids");
        t.modes.forEach((m, j) => {
          const row = el("button", "tpl-mode-row" + (i === state.sel.t && j === state.sel.m ? " is-sel" : ""));
          row.type = "button";
          row.appendChild(el("span", "tm-label", m.label || `模式${j + 1}`));
          const wfName = m.path ? String(m.path).split(/[\\/]/).pop() : "";
          if (wfName) { row.appendChild(el("span", "tm-wf", wfName)); row.title = m.path; }
          row.addEventListener("click", () => { state.sel = { t: i, m: j }; render(); });
          kids.appendChild(row);
        });
        aside.appendChild(kids);
      }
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
    KINDS.forEach(([v, label]) => {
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
  // 已选项（s≠null）＝可编辑模板默认值（写 s.def，空＝删回落工作流原值）；未选项只读展示文件原值。
  // 消费端（数字人/工坊/导演台/画布）只显示白名单项，面板基线与生成兜底都取 def（见 canvas/wf-templates.js）。
  function fieldControl(f, s) {
    const box = el("div", "wp-param");
    const writable = !!s;
    const cur = writable ? (s.def != null && s.def !== "" ? s.def : f.value) : f.value;
    const commit = (val) => {
      if (!writable) return;
      if (val === "" || val == null) delete s.def; else s.def = val;
      markDirty();
    };
    if (f.kind === "combo" && f.options) {
      const sel = el("select", "wp-input");
      f.options.forEach((o) => { const op = el("option"); op.value = String(o); op.textContent = String(o); sel.appendChild(op); });
      sel.value = String(cur ?? "");
      sel.disabled = !writable;
      if (writable) sel.addEventListener("change", () => commit(sel.value));
      box.appendChild(sel);
    } else if (f.kind === "range") {
      const rng = el("input", "wp-rng"); rng.type = "range"; rng.disabled = !writable;
      const num = el("input", "wp-input wp-num"); num.type = "number"; num.step = "any"; num.disabled = !writable;
      if (f.min != null) { rng.min = String(f.min); num.min = String(f.min); }
      if (f.max != null) { rng.max = String(f.max); num.max = String(f.max); }
      if (f.step != null) rng.step = String(f.step);
      rng.value = String(cur ?? ""); num.value = cur == null ? "" : String(cur);
      if (writable) {
        rng.addEventListener("input", () => { num.value = rng.value; });
        rng.addEventListener("change", () => commit(Number(rng.value)));
        num.addEventListener("change", () => commit(num.value === "" ? "" : Number(num.value)));
      }
      box.append(rng, num);
    } else if (f.kind === "bool") {
      const c2 = document.createElement("input"); c2.type = "checkbox"; c2.className = "wp-check"; c2.checked = !!cur; c2.disabled = !writable;
      if (writable) c2.addEventListener("change", () => commit(c2.checked));
      box.appendChild(c2);
    } else if (f.kind === "text") {
      const inp = el("input", "wp-input"); inp.type = "text"; inp.value = String(cur ?? ""); inp.disabled = !writable;
      if (writable) inp.addEventListener("change", () => commit(inp.value === "" ? "" : inp.value));
      box.appendChild(inp);
    } else {
      const num = el("input", "wp-input"); num.type = "number"; num.step = "any"; num.disabled = !writable;
      if (f.min != null) num.min = String(f.min);
      if (f.max != null) num.max = String(f.max);
      num.value = cur == null ? "" : String(cur);
      if (writable) num.addEventListener("change", () => commit(num.value === "" ? "" : Number(num.value)));
      box.appendChild(num);
      if (f.seed) {
        const rnd = el("button", "wp-rand", "随机");
        rnd.type = "button"; rnd.disabled = !writable;
        if (writable) rnd.addEventListener("click", () => {
          const nv = Math.floor(Math.random() * 2 ** 31);
          num.value = String(nv); commit(nv);
        });
        box.appendChild(rnd);
      }
    }
    return box;
  }
  /* 取字段：与数字人 loadWfFields 同口径（motion.js:1856）——按「当前关着哪些组」拉可见字段。
     关掉的组不进 prompt，其参数弹层不露，本页同样不露（点胶囊开组即回来）。
     分组开关直接读写数字人那份 localStorage（motion resolveOffGroups/persistOff 同键同结构，见 docs/keys.md）：
     没记录先按文件自带态播种回写，之后两边点开关都落同一份——双向同步。
     工坊关组存卡片数据（workshop.js:455）不在此键；story 各键仅导演台自用，跨页以 motion 为准。 */
  const MOTION_LS = { off: "manshiguang:motion:offgroups", auth: "manshiguang:motion:auth" };
  function readOffStore() {
    try { return JSON.parse(localStorage.getItem(MOTION_LS.off) || "{}"); } catch (_) { return {}; }
  }
  function writeOff(path, off) {
    try {
      const store = readOffStore();
      store[path] = off;
      localStorage.setItem(MOTION_LS.off, JSON.stringify(store));
    } catch (_) { /* 存不上本次会话内仍生效 */ }
  }
  async function loadFields(path) {
    const g = await IMG.comfyWorkflowGroups(path);
    const seed = Array.isArray(g.seed) ? g.seed : [];
    const store = readOffStore();
    let off = Array.isArray(store[path]) ? store[path] : null;
    if (!off) { off = seed; writeOff(path, off); } // 播种回写＝motion resolveOffGroups 同口径
    const list = await IMG.comfyWorkflowFields(path, off);
    return { list, off, seed, groups: g.groups || [] };
  }
  async function applyOff(path, off) { // 点分组胶囊：写回同一份记录，重取字段再整页重绘
    writeOff(path, off);
    try {
      state.fields[path] = { ...(state.fields[path] || {}), off, list: await IMG.comfyWorkflowFields(path, off) };
    } catch (err) { toast(`重取字段失败：${errText(err)}`, true); }
    render();
  }
  /* 跨页即时同步：本页缓存的是拉取那一刻的关组状态，数字人那边点过开关不重取就会「103 vs 101」对不上。
     同源另一页写共享键时 storage 事件到达本页 → 按新记录重取字段重绘（写入方本页不触发，无重复拉取）。 */
  window.addEventListener("storage", (e) => {
    if (e.key === MOTION_LS.auth) { state.auth = e.newValue !== "0"; render(); return; }
    if (e.key !== MOTION_LS.off) return;
    let store = {};
    try { store = JSON.parse(e.newValue || "{}"); } catch (_) { return; }
    for (const p of Object.keys(state.fields)) {
      const off = Array.isArray(store[p]) ? store[p] : null;
      if (!off || JSON.stringify(off) === JSON.stringify(state.fields[p].off)) continue;
      state.fields[p].off = off;
      IMG.comfyWorkflowFields(p, off).then((list) => { state.fields[p].list = list; render(); }).catch(() => render());
    }
  });
  const isIn = (list, f) => list.some((x) => x.nodeId === f.nodeId && x.key === f.key);
  let pinsWasOpen = true; // 常用区折叠态（重绘后保持，motion 弹层同口径）
  let allWasOpen = false; // 全部参数默认折叠
  function renderWhitelist(t, mode) {
    const wrap = el("div", "tpl-wl");
    wrap.appendChild(el("h3", "side-title", `参数白名单 · ${mode.label || "本模式"}`));
    if (!mode.path) { wrap.appendChild(el("p", "tpl-empty", "先给本模式选工作流。")); return wrap; }
    const cached = state.fields[mode.path];
    if (cached) { // 别的页（数字人）改过关组状态且本页没收到 storage 事件（如对方是刷新后写的）→ 进区即对账
      const rec = readOffStore()[mode.path];
      if (Array.isArray(rec) && JSON.stringify(rec) !== JSON.stringify(cached.off)) {
        cached.off = rec;
        IMG.comfyWorkflowFields(mode.path, rec).then((list) => { cached.list = list; render(); }).catch(() => render());
      }
    }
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
      }, "与数字人「全部参数」同口径：分组开关与「以传入素材为准」直接读写数字人记忆的本地产物，两边同步"));
      if (mode.fields.length) wrap.appendChild(el("p", "tpl-warn", `已存 ${mode.fields.length} 项白名单（未拉取字段核对）。`));
      return wrap;
    }
    if (cached.groups.length) {
      const grow = el("div", "wf-groups");
      grow.appendChild(el("span", "tpl-hint",
        "分组开关：点「关闭 X」＝自动收进白名单并设默认关（保存后各页选此模板即不执行该组），只显示一个变色的「默认关」；点回「启用 X」＝撤销这份收进。"
        + "关掉的组其参数本页同时收起（与数字人弹层双向同步）。"
        + "点 ☆ 才拆成 ★＋默认开/关 两个独立按钮＝显式收进（各页胶囊可见、默认开，用户现场可改）。"
        + "配了才显示：白名单为空＝各页不出现分组胶囊（生成全听工作流文件）；收进＝各页只显示勾选项，未勾的组听文件原样。"));
      const pills = el("div", "chip-row");
      if (!Array.isArray(mode.groups)) mode.groups = []; // 必须先建真身：schema 与 mode.groups 同引用，否则 push 完找不到
      const schema = mode.groups;
      const gOf = (name) => schema.find((x) => (typeof x === "string" ? x : x && x.name) === name);
      const rmOf = (name) => { const i = schema.findIndex((x) => (typeof x === "string" ? x : x && x.name) === name); if (i >= 0) schema.splice(i, 1); }; // 原地删：schema 是 mode.groups 的闭包引用，重新赋值会失效
      /* 紧凑/展开由 vis 决定（def 只管默认态）：黑胶囊关闭＝自动收进 {def:false}（无 vis）→ 只显一个变色的「默认关」；
         点过 ☆＝显式收进 {def,vis:true} → 拆成 ★＋默认开/关 两个独立按钮，改默认关也不收回。
         旧数据无 vis：def!==false 视作显式（保持原 ★ 观感），def===false 视作自动收进。 */
      const normEntry = (name) => {
        const entry = gOf(name);
        if (typeof entry !== "string") return entry || null; // 对象项原样，缺项 null
        const o = { name, def: true }; // 手改 JSON 的字符串项 → 规范成对象
        schema[schema.findIndex((x) => x === name)] = o;
        return o;
      };
      const isExplicit = (e) => e.vis === true || e.def !== false;
      for (const g of cached.groups) {
        const on = !cached.off.includes(g);
        const slot = el("span", "tpl-grp");
        slot.appendChild(btn("chip" + (on ? " is-on" : ""), (on ? "启用 " : "关闭 ") + g, () => {
          const entry = normEntry(g);
          if (on) { if (entry) entry.def = false; else schema.push({ name: g, def: false }); } // 关闭＝自动收进+默认关
          else if (entry && !isExplicit(entry)) rmOf(g); // 启用＝撤销自动收进；显式收进（★）保留，只切本页预览
          markDirty();
          applyOff(mode.path, on ? [...cached.off, g] : cached.off.filter((x) => x !== g));
        }, on ? "点击关闭该分组：自动收进白名单并设默认关（保存后各页选此模板即生效）；组内参数本页同时收起" : "点击重新启用该分组：撤销自动收进（显式 ☆ 收进的保留，只改本页预览）"));
        const entry = gOf(g);
        if (!entry) {
          slot.appendChild(btn("wp-pin", "☆", () => {
            schema.push({ name: g, def: true, vis: true });
            markDirty(); render();
          }, "显式收进白名单（拆成 ★＋默认开/关 两个独立按钮）：各页胶囊可见、默认开、用户现场可改；不收＝各页不显分组胶囊"));
        } else if (!isExplicit(entry)) { // 紧凑态：黑胶囊自动收进，只显一个变色的「默认关」
          slot.appendChild(btn("wp-move is-on", "默认关", () => { normEntry(g).vis = true; markDirty(); render(); },
            "已自动收进：该组默认关（保存后各页选此模板即生效）。点击展开为显式收进（拆出 ★）"));
        } else {
          const e = normEntry(g);
          e.vis = true;
          slot.appendChild(btn("wp-pin is-on", "★", () => { rmOf(g); markDirty(); render(); }, "已显式收进白名单：点击移出（各页不显该组胶囊，生成听文件）"));
          const offDef = e.def === false;
          slot.appendChild(btn("wp-move" + (offDef ? "" : " is-on"), offDef ? "默认关" : "默认开", () => {
            e.def = offDef; markDirty(); render(); // offDef＝当前是否关，取它即翻到另一态（旧写 !offDef 恒等当前值，翻不动）
          }, "各页选此模板时该组的初始态（点击切换开/关）"));
        }
        pills.appendChild(slot);
      }
      pills.appendChild(btn("chip", "重置", () => applyOff(mode.path, cached.seed.slice()), "恢复该工作流文件自带的分组启用/旁路状态（只改本页字段显隐，不动白名单与默认关配置）"));
      grow.appendChild(pills);
      wrap.appendChild(grow);
    }
    wrap.appendChild(el("p", "tpl-hint",
      "素材为准（配了才显示）：不收进＝各页不出现该行（生成沿用各页现值/默认）；收进＝各页显示该行且选模板时按默认态播种。开＝提交前清掉工作流自带的多余图片/音频/视频加载节点、素材包里烧死的旧文件名、示例文本节点里写死的模板文案（CLIP 提示词编码不动），只认本次实际传入的素材与提示词；关＝完全按工作流原样生成。"));
    const authRow = el("div", "tpl-auth-row");
    // 黑底胶囊＝本页预览开关（写数字人共享键，双向同步；auth 无白名单联动）；☆/★＝收进/移出模板 + 默认开/关。
    const slot = el("span", "tpl-grp");
    slot.appendChild(btn("chip" + (state.auth ? " is-on" : ""), (state.auth ? "启用 " : "关闭 ") + "素材为准", () => {
      state.auth = !state.auth;
      try { localStorage.setItem(MOTION_LS.auth, state.auth ? "1" : "0"); } catch (_) {}
      render();
    }, state.auth ? "点击关闭该预览（与数字人弹层双向同步）" : "点击启用该预览（与数字人弹层双向同步）"));
    if (mode.auth == null) {
      slot.appendChild(btn("wp-pin", "☆", () => {
        mode.auth = true; markDirty(); render();
      }, "收进模板（配了才显示：不收进＝各页不出现该行；收进＝各页选此模板时按默认态播种，之后可改）"));
    } else {
      slot.appendChild(btn("wp-pin is-on", "★", () => {
        delete mode.auth; markDirty(); render();
      }, "已收进模板：点击移出（各页恢复不显示该行）"));
      const on = mode.auth !== false;
      slot.appendChild(btn("wp-move" + (on ? " is-on" : ""), on ? "默认开" : "默认关", () => {
        mode.auth = !on; markDirty(); render();
      }, "各页选此模板时「素材为准」的初始态（点击切换开/关）"));
    }
    authRow.appendChild(slot);
    wrap.appendChild(authRow);

    wrap.appendChild(el("p", "tpl-hint",
      `共 ${cached.list.length} 项` + (cached.off.length ? `，已关 ${cached.off.length} 组` : "")
      + `，已选 ${mode.fields.length} 项：各页（数字人/工坊/导演台/画布）参数弹层只露已选（顺序即面板顺序；配了才显示——一项不选＝各页不露参数，生成按工作流原值）。`
      + "已选项可直接改值＝模板默认值（留空＝沿用工作流原值）；各页基线与生成兜底都取此值。"));
    const gone = mode.fields.filter((s) => !isIn(cached.list, s));
    if (gone.length) {
      wrap.appendChild(el("p", "tpl-warn", `白名单里 ${gone.length} 项当前不可见：${gone.map((s) => s.label || s.key).join("、")}（多为所在分组已关闭，开组即回来；保存时保留）。`));
    }
    const goneG = (mode.groups || []).filter((x) => !cached.groups.includes(typeof x === "string" ? x : x && x.name));
    if (goneG.length) {
      wrap.appendChild(el("p", "tpl-warn", `分组白名单里 ${goneG.length} 项在当前工作流不存在：${goneG.map((x) => (typeof x === "string" ? x : x && x.name)).join("、")}（文件改了组名？保存时保留）。`));
    }
    const meta = (f) => {
      const m = el("div", "wl-meta");
      m.append(el("code", "wl-id", `${f.classType} #${f.nodeId} · ${f.key}`), el("span", "wl-kind", f.kind));
      return m;
    };
    const cell = (f) => { // 已选＝is-on（可改名/调序/移出/设默认值）；未选＝☆ 显示加入（只读展示文件原值）。两区共用
      const i = mode.fields.findIndex((x) => x.nodeId === f.nodeId && x.key === f.key);
      const c = el("div", "wp-cell" + (i >= 0 ? " is-on" : ""));
      const cap = el("div", "wp-cap");
      const act = el("span", "wp-cap-act");
      let sel = null;
      if (i >= 0) {
        const s = mode.fields[i]; sel = s;
        const lab = el("input", "ti-wl-label"); lab.value = s.label || f.label; lab.placeholder = f.label;
        lab.title = "点此改展示名（各页参数弹层里显示的名字）";
        lab.addEventListener("input", () => { s.label = lab.value; markDirty(); });
        const swap = (d) => {
          const j = i + d;
          if (j < 0 || j >= mode.fields.length) return;
          [mode.fields[i], mode.fields[j]] = [mode.fields[j], mode.fields[i]];
          markDirty(); render();
        };
        const up = btn("wp-move", "◀", () => swap(-1), "上移（弹层里更靠前）");
        up.disabled = i <= 0;
        const down = btn("wp-move", "▶", () => swap(1), "下移");
        down.disabled = i >= mode.fields.length - 1;
        act.append(up, down);
        if (s.def != null && s.def !== "") {
          act.appendChild(btn("wp-move", "↺", () => { delete s.def; markDirty(); render(); },
            `已设模板默认值，点击回落工作流原值（${f.value}）`));
        }
        act.appendChild(btn("wp-pin is-on", "★", () => {
          mode.fields.splice(i, 1);
          markDirty(); render();
        }, "已选：点击移出白名单（弹层不再显示）"));
        cap.append(lab, act);
      } else {
        cap.appendChild(el("span", "wp-label", f.label));
        act.appendChild(btn("wp-pin", "☆ 显示", () => {
          mode.fields.push({ nodeId: f.nodeId, key: f.key, label: f.label });
          markDirty(); render();
        }, "加入白名单（各页参数弹层只显示此项；加入后可在卡片上设模板默认值）"));
        cap.appendChild(act);
      }
      c.append(cap, fieldControl(f, sel), meta(f));
      return c;
    };
    const picked = mode.fields
      .map((s) => cached.list.find((f) => f.nodeId === s.nodeId && f.key === s.key))
      .filter(Boolean);
    if (picked.length) {
      const dg = el("details", "wp-pins");
      dg.appendChild(el("summary", null, `常用参数（${picked.length}）`));
      const r = el("div", "wp-row");
      picked.forEach((f) => r.appendChild(cell(f)));
      dg.appendChild(r);
      dg.open = pinsWasOpen;
      dg.addEventListener("toggle", () => { pinsWasOpen = dg.open; });
      wrap.appendChild(dg);
    } else {
      wrap.appendChild(el("p", "tpl-hint", "还没选参数：在「全部参数」点 ☆ 显示，置顶到常用参数。"));
    }
    const det = el("details", "wp-all");
    det.appendChild(el("summary", null, `全部参数（${cached.list.length}）`));
    const grid = el("div", "wp-row");
    cached.list.forEach((f) => grid.appendChild(cell(f)));
    det.appendChild(grid);
    det.open = allWasOpen; // 勾选会整块重绘，折叠态自己记
    det.addEventListener("toggle", () => { allWasOpen = det.open; });
    wrap.appendChild(det);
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
    try { const a = localStorage.getItem(MOTION_LS.auth); if (a != null) state.auth = a !== "0"; } catch (_) {}
    await loadAll();
    const q = new URLSearchParams(location.search);
    const tplId = q.get("tpl");
    if (tplId) {
      const i = state.list.findIndex((t) => t.id === tplId);
      if (i >= 0) {
        const wf = q.get("wf");
        const m = wf ? state.list[i].modes.findIndex((x) => x.path === wf) : 0;
        state.sel = { t: i, m: m >= 0 ? m : 0 };
        state.expanded[state.list[i].id] = true; // 深链跳来的模板强制展开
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
