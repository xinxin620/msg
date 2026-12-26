/* publish.js：视频发布页视图层（逻辑/存储见 publish-data.js，机制见 docs/publish.md）。
   半自动：本页不向平台发任何请求——「去发布」＝复制文案 + 新标签打开该平台上传页 + 记一条历史。 */
(() => {
  "use strict";

  const D = () => window.__MS_PUBLISH__;
  const FSA = () => window.__MS_MEDIA_FSA__ || null;
  const GEN = () => window.__MS_STORY_GEN__ || null;
  const $ = (s) => document.querySelector(s);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const esc = (v) => String(v).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

  const state = {
    tab: D().readTab(),
    size: D().readSize(),
    draft: D().newDraft(),
    drafts: [],
    accounts: [],
    history: [],
    localFiles: new Map(), // lid → File（仅内存，刷新即失）
    pick: { open: false, source: "canvas", items: [], loading: false, loaded: false, noAuth: [], errors: [] },
    media: { loaded: false, loading: false, video: 0, image: 0, noAuth: [], errors: [] }, // 概览素材计数
    cal: { y: new Date().getFullYear(), m: new Date().getMonth() },
    editingAccount: null,
  };

  let toastTimer = 0;
  function toast(msg, bad) {
    const t = $("#wsToast");
    if (!t) return;
    t.textContent = msg;
    t.classList.toggle("is-bad", !!bad);
    t.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { t.hidden = true; }, 3000);
  }

  function fmtBytes(size) {
    if (!Number.isFinite(size)) return "";
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / 1024 / 1024).toFixed(1)} MB`;
  }
  function fmtWhen(ms) {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function fmtAgo(ms) {
    const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (s < 60) return "刚刚";
    if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
    if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
    return `${Math.floor(s / 86400)} 天前`;
  }

  /* ===== 剪贴板（抄 story.js copyText：clipboard 失败退 execCommand，按钮文案回执） ===== */
  function copyText(text, btn, onFail) {
    const done = (ok) => {
      if (btn) {
        const old = btn.textContent;
        btn.textContent = ok ? "已复制" : "复制失败";
        window.setTimeout(() => { btn.textContent = old; }, 1600);
      }
      if (!ok && onFail) onFail();
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => done(true), () => fallback(text, done));
    } else {
      fallback(text, done);
    }
  }
  function fallback(text, done) {
    try {
      const ta = el("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      done(ok);
    } catch (_) {
      done(false);
    }
  }

  /* ===== 视频：预览 URL 与路径文本 ===== */
  async function videoUrl(v) {
    if (!v) return null;
    if (v.src === "local") {
      const f = state.localFiles.get(v.lid);
      return f ? URL.createObjectURL(f) : null;
    }
    if (v.src === "canvas") return `/__media/${String(v.path).split("/").map(encodeURIComponent).join("/")}?root=${v.root}`;
    return FSA() ? FSA().srcFor(v) : null;
  }
  function videoPathText(v) {
    if (!v) return "";
    if (v.src === "local") return `本地文件（未落盘）：${v.name}`;
    return v.path || v.rel || v.name;
  }

  /* ===== 分区切换 ===== */
  function renderTabs() {
    const bar = $("#pubTabs");
    if (!bar) return;
    bar.innerHTML = "";
    const pending = state.drafts.filter((d) => !d.publishedAt).length;
    const counts = { overview: pending, compose: "", drafts: state.drafts.length, history: state.history.length, calendar: state.drafts.filter((d) => d.scheduleDate).length, accounts: state.accounts.length };
    D().TABS.forEach((t) => {
      const b = el("button", `pub-tab${t.id === state.tab ? " is-active" : ""}`, t.label);
      b.type = "button";
      b.dataset.tab = t.id;
      if (counts[t.id] !== "") b.appendChild(el("span", "pill-n", String(counts[t.id])));
      bar.appendChild(b);
    });
    D().TABS.forEach((t) => {
      const sec = $(`#sec-${t.id}`);
      if (sec) sec.hidden = t.id !== state.tab;
    });
    // 概览数字全是 state 派生：任何一次 renderTabs（增删改后都会调）顺带刷新可见的概览
    if (state.tab === "overview") renderOverview();
  }

  /* ===== 工作概览 ===== */
  async function loadMediaCounts() {
    if (state.media.loading) return;
    state.media.loading = true;
    let video = 0;
    let image = 0;
    const noAuth = [];
    const errors = [];
    try {
      const resp = await fetch("/__media_index/", { cache: "no-store" });
      const data = await resp.json();
      if (data.ok) {
        (data.items || []).forEach((i) => {
          if (i.kind === "video") video += 1;
          else if (i.kind === "image") image += 1;
        });
      } else errors.push(data.error || "画布源枚举失败");
    } catch (e) {
      errors.push(`画布源：${(e && e.message) || e}`);
    }
    if (FSA()) {
      const r = await Promise.allSettled([FSA().scanStory(), FSA().scanMotion(), FSA().scanWorkshop(), FSA().scanVoices()]);
      r.forEach((x, i) => {
        if (x.status !== "fulfilled") { errors.push(`${PICK_SOURCES[i + 1].label}：${(x.reason && x.reason.message) || x.reason}`); return; }
        (x.value.items || []).forEach((it) => {
          if (it.kind === "video") video += 1;
          else if (it.kind === "image") image += 1;
        });
        (x.value.noAuth || []).forEach((n) => { if (!noAuth.includes(n)) noAuth.push(n); });
        (x.value.errors || []).forEach((er) => { if (!errors.includes(er)) errors.push(er); });
      });
    } else noAuth.push("目录授权模块未加载");
    state.media = { loaded: true, loading: false, video, image, noAuth, errors };
    renderOverview();
  }

  function ovCard(icon, num, label, sub) {
    const card = el("div", "ov-card");
    const ic = el("span", "ov-ic");
    ic.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#${icon}"></use></svg>`;
    card.appendChild(ic);
    const box = el("div", "ov-info");
    box.appendChild(el("div", "ov-num", String(num)));
    box.appendChild(el("div", "ov-label", label));
    if (sub) box.appendChild(el("div", "ov-sub", sub));
    card.appendChild(box);
    return card;
  }

  function renderOverview() {
    const cards = $("#ovCards");
    if (!cards) return;
    const pending = state.drafts.filter((d) => !d.publishedAt);
    const scheduled = pending.filter((d) => d.scheduleDate).length;
    const platforms = new Set(state.accounts.map((a) => a.platform)).size;
    const m = state.media;
    cards.innerHTML = "";
    cards.appendChild(ovCard("s-icon-send", pending.length, "待发内容", `已排期 ${scheduled} · 草稿 ${pending.length - scheduled}`));
    cards.appendChild(ovCard("s-icon-play", state.history.length, "去发布流水", "每次点「去发布」记一行"));
    cards.appendChild(ovCard("s-icon-acct", state.accounts.length, "平台账号", `覆盖 ${platforms} 个平台（不接授权）`));
    cards.appendChild(ovCard("s-icon-refresh", m.loaded ? m.video + m.image : "…", "素材总数", m.loaded ? `视频 ${m.video} · 图片 ${m.image}${m.noAuth.length ? ` · 未授权 ${m.noAuth.length}` : ""}` : "正在扫描…"));
    if (m.loaded && (m.noAuth.length || m.errors.length)) {
      const note = el("p", "ws-hint ov-media-note", [m.noAuth.length ? `未授权源：${m.noAuth.join("、")}` : "", m.errors.length ? `读取失败：${m.errors.join("；")}` : ""].filter(Boolean).join("　"));
      cards.appendChild(note);
    }
    if (!m.loaded && !m.loading) loadMediaCounts();

    const plats = $("#ovPlatforms");
    plats.innerHTML = "";
    const byPlat = {};
    state.accounts.forEach((a) => { byPlat[a.platform] = (byPlat[a.platform] || 0) + 1; });
    D().PLATFORMS.filter((p) => p.id !== "other" || byPlat.other).forEach((p) => {
      const chip = el("button", "ov-plat");
      chip.type = "button";
      chip.appendChild(el("span", "ov-plat-name", p.label));
      chip.appendChild(el("span", `badge${byPlat[p.id] ? " is-on" : ""}`, byPlat[p.id] ? `${byPlat[p.id]} 账号` : "未登记"));
      chip.title = p.upload ? `${p.label}：${p.upload}` : `${p.label}：自行在账号卡填上传页`;
      chip.addEventListener("click", () => switchTab("accounts"));
      plats.appendChild(chip);
    });

    const acctBox = $("#ovAccounts");
    acctBox.innerHTML = "";
    if (!state.accounts.length) {
      acctBox.innerHTML = '<div class="ws-empty">还没有登记账号。点「管理账号」添加，备稿时才能勾选发往哪个号。</div>';
    } else {
      state.accounts.slice(0, 6).forEach((a) => {
        const row = el("button", "ov-acct");
        row.type = "button";
        row.appendChild(el("span", "ov-acct-name", a.name || "（未命名）"));
        row.appendChild(el("span", "hst-plat", D().platformLabel(a.platform)));
        row.appendChild(el("span", "ov-acct-up", a.upload ? "有上传页" : "缺上传页"));
        row.addEventListener("click", () => switchTab("accounts"));
        acctBox.appendChild(row);
      });
      if (state.accounts.length > 6) {
        const more = el("button", "mini-btn", `管理全部 ${state.accounts.length} 个账号 →`);
        more.type = "button";
        more.addEventListener("click", () => switchTab("accounts"));
        acctBox.appendChild(more);
      }
    }

    const todayBox = $("#ovToday");
    todayBox.innerHTML = "";
    const today = D().today();
    const due = pending.filter((d) => d.scheduleDate === today);
    if (!due.length) {
      todayBox.innerHTML = `<div class="ws-empty">今天（${today}）没有排期到点的草稿。${pending.length ? "去「发布日历」给待发的排个日期。" : "先去「视频发布」备一条稿。"}</div>`;
    } else {
      due.forEach((d) => {
        const row = el("button", "ov-due");
        row.type = "button";
        row.appendChild(el("span", "ov-due-title", d.title || d.video?.name || "未命名"));
        row.appendChild(el("span", "ov-due-file", d.video ? d.video.name : "没挂视频"));
        row.appendChild(el("span", "badge", d.accounts.length ? `目标 ${d.accounts.length} 平台` : "未选平台"));
        row.addEventListener("click", () => editDraft(d));
        todayBox.appendChild(row);
      });
    }

    const recent = $("#ovRecent");
    recent.innerHTML = "";
    if (!state.history.length) {
      recent.innerHTML = '<div class="ws-empty">还没有发布记录。每次点「去发布」会在这里留一行。</div>';
    } else {
      state.history.slice(0, 6).forEach((h) => {
        const row = el("div", "hst-row");
        row.appendChild(el("span", "hst-plat", D().platformLabel(h.platform)));
        row.appendChild(el("span", "hst-title", h.title || "（无标题）"));
        row.appendChild(el("span", "hst-ago", fmtAgo(h.at)));
        recent.appendChild(row);
      });
      if (state.history.length > 6) {
        const more = el("button", "mini-btn", `查看全部 ${state.history.length} 条 →`);
        more.type = "button";
        more.addEventListener("click", () => switchTab("history"));
        recent.appendChild(more);
      }
    }
  }

  /* ===== 备稿台 ===== */
  async function renderCompose() {
    const d = state.draft;
    $("#cTitle").value = d.title;
    $("#cDesc").value = d.desc;
    $("#cTags").value = d.tags;
    $("#cDate").value = d.scheduleDate || "";
    $("#cNote").value = d.note || "";
    $("#descCount").textContent = `${d.desc.length} 字`;
    renderAccountChips();
    await renderVideoSlot();
  }

  function renderAccountChips() {
    const box = $("#cAccounts");
    if (!box) return;
    box.innerHTML = "";
    if (!state.accounts.length) {
      const hint = el("span", "chip-sub", "还没有账号 → 去「账号管理」添加");
      hint.style.color = "var(--muted)";
      hint.style.fontSize = "12.5px";
      box.appendChild(hint);
      return;
    }
    state.accounts.forEach((a) => {
      const on = state.draft.accounts.includes(a.id);
      const plat = D().platformLabel(a.platform);
      const c = el("button", `chip${on ? " is-on" : ""}`);
      c.type = "button";
      c.appendChild(el("span", "", a.name || plat));
      if (a.name && a.name !== plat) c.appendChild(el("span", "chip-sub", plat));
      c.addEventListener("click", () => {
        const list = state.draft.accounts;
        const i = list.indexOf(a.id);
        if (i >= 0) list.splice(i, 1);
        else list.push(a.id);
        renderAccountChips();
        syncGoButtons();
      });
      box.appendChild(c);
    });
  }

  async function renderVideoSlot() {
    const slot = $("#videoSlot");
    const v = state.draft.video;
    slot.innerHTML = "";
    slot.classList.toggle("is-set", !!v);
    if (!v) {
      slot.appendChild(el("p", "vs-meta", "还没选视频。从素材管理挑一条，或直接选本地文件。"));
      appendVideoActions(slot, null);
      return;
    }
    const name = el("div", "vs-name", v.name);
    slot.appendChild(name);
    const meta = el("div", "vs-meta", `${v.src === "fsa" ? "授权目录" : v.src === "canvas" ? "画布/服务根" : "本地文件"} · ${fmtBytes(v.size)}${v.mtime ? " · " + fmtWhen(v.mtime * 1000) : ""}`);
    slot.appendChild(meta);
    if (v.src === "local" && !state.localFiles.has(v.lid)) {
      slot.appendChild(el("div", "vs-meta", "本地文件刷新后失效，重选一次或改用素材管理里的文件。"));
    }
    const url = await videoUrl(v);
    if (url) {
      const video = el("video");
      video.controls = true;
      video.preload = "metadata";
      video.src = url;
      slot.appendChild(video);
    }
    appendVideoActions(slot, v);
  }
  function appendVideoActions(slot, v) {
    const row = el("div", "vs-actions");
    const pick = el("button", "mini-btn", "从素材管理选");
    pick.type = "button";
    pick.addEventListener("click", openPick);
    row.appendChild(pick);
    const local = el("button", "mini-btn", "选本地文件");
    local.type = "button";
    local.addEventListener("click", pickLocal);
    row.appendChild(local);
    const last = D().readLastVideo();
    if (last && (!v || v.name !== last.name)) {
      const again = el("button", "mini-btn", `再用「${last.name}」`);
      again.type = "button";
      again.addEventListener("click", () => {
        state.draft.video = last;
        D().writeLastVideo(last);
        renderVideoSlot();
        syncGoButtons();
      });
      row.appendChild(again);
    }
    if (v) {
      const cp = el("button", "mini-btn", "复制路径");
      cp.type = "button";
      cp.addEventListener("click", () => copyText(videoPathText(v), cp, () => showTextModal("复制视频路径", videoPathText(v))));
      row.appendChild(cp);
      if (v.src === "canvas") {
        const open = el("button", "mini-btn", "打开所在目录");
        open.type = "button";
        open.addEventListener("click", () => openFolder(v));
        row.appendChild(open);
      }
      const clr = el("button", "mini-btn", "换一条");
      clr.type = "button";
      clr.addEventListener("click", () => { state.draft.video = null; renderVideoSlot(); syncGoButtons(); });
      row.appendChild(clr);
    }
    slot.appendChild(row);
  }

  function syncGoButtons() {
    const v = state.draft.video;
    const ready = !!v && !!state.draft.accounts.length;
    $("#cGo").disabled = !ready;
    $("#cGo").title = !v ? "先选一条视频" : !state.draft.accounts.length ? "先勾一个平台账号" : "复制文案并打开该平台上传页";
  }

  function pickLocal() {
    const input = el("input");
    input.type = "file";
    input.accept = "video/*";
    input.addEventListener("change", () => {
      const f = input.files && input.files[0];
      if (!f) return;
      const lid = D().uid("f");
      state.localFiles.set(lid, f);
      state.draft.video = { src: "local", lid, name: f.name, size: f.size, mtime: Math.floor((f.lastModified || Date.now()) / 1000) };
      if (!state.draft.title) state.draft.title = f.name.replace(/\.[^.]+$/, "");
      $("#cTitle").value = state.draft.title;
      renderVideoSlot();
      syncGoButtons();
      toast("已选本地文件（只在本页有效，刷新需重选）");
    });
    input.click();
  }

  /* ===== 选片弹层（复用素材管理五源） ===== */
  const PICK_SOURCES = [
    { id: "canvas", label: "画布" },
    { id: "story", label: "剧情导演台" },
    { id: "motion", label: "数字人视频" },
    { id: "workshop", label: "图片工坊" },
    { id: "voices", label: "音色库" },
  ];
  const SCANNERS = { story: "scanStory", motion: "scanMotion", workshop: "scanWorkshop", voices: "scanVoices" };

  function openPick() {
    if (!FSA()) { toast("目录授权模块未加载，请刷新页面", true); return; }
    $("#pickModal").hidden = false;
    renderPick();
    if (!state.pick.loaded) loadPickSource(state.pick.source);
  }
  function closePick() { $("#pickModal").hidden = true; }

  async function loadPickSource(source) {
    state.pick.source = source;
    state.pick.loading = true;
    state.pick.items = [];
    renderPick();
    try {
      if (source === "canvas") {
        const resp = await fetch("/__media_index/", { cache: "no-store" });
        const data = await resp.json();
        const list = data.ok ? data.items || [] : [];
        state.pick.items = list.filter((i) => i.kind === "video").map((i) => ({ src: "canvas", root: i.root, path: i.path, rel: i.path, name: i.name, size: i.size, mtime: i.mtime, group: `根 ${i.root}` }));
        state.pick.errors = data.ok ? [] : [data.error || "枚举失败"];
      } else {
        const r = await FSA()[SCANNERS[source]]();
        state.pick.items = (r.items || []).filter((i) => i.kind === "video").map((i) => ({ ...i, src: "fsa" }));
        state.pick.noAuth = r.noAuth || [];
        state.pick.errors = r.errors || [];
      }
    } catch (e) {
      state.pick.items = [];
      state.pick.errors = [(e && e.message) || String(e)];
    } finally {
      state.pick.loading = false;
      state.pick.loaded = true;
      renderPick();
    }
  }

  function renderPick() {
    const bar = $("#pickSources");
    bar.innerHTML = "";
    PICK_SOURCES.forEach((s) => {
      const c = el("button", `chip${s.id === state.pick.source ? " is-on" : ""}`, s.label);
      c.type = "button";
      c.addEventListener("click", () => { if (!state.pick.loading) loadPickSource(s.id); });
      bar.appendChild(c);
    });
    const body = $("#pickBody");
    body.innerHTML = "";
    if (state.pick.loading) { body.appendChild(el("p", "ws-hint", "正在读取目录…")); return; }
    if (state.pick.noAuth.length) body.appendChild(el("p", "ws-hint", `未授权：${state.pick.noAuth.join("、")}。去对应页跑一次生成完成根目录授权。`));
    if (state.pick.errors.length) body.appendChild(el("p", "ws-hint", `读取失败：${state.pick.errors.join("；")}`));
    if (!state.pick.items.length) {
      if (!state.pick.noAuth.length && !state.pick.errors.length) body.appendChild(el("div", "ws-empty", "这个源里没有视频文件。"));
      return;
    }
    const grid = el("div", "pick-grid");
    const chosen = state.draft.video;
    state.pick.items.slice(0, 240).forEach((item) => {
      const on = chosen && chosen.name === item.name && chosen.path === item.path;
      const card = el("button", `pick-item${on ? " is-on" : ""}`);
      card.type = "button";
      card.appendChild(el("div", "pick-name", item.name));
      card.appendChild(el("div", "pick-sub", `${fmtBytes(item.size)} · ${fmtWhen((item.mtime || 0) * 1000)}`));
      card.appendChild(el("div", "pick-sub", item.group || item.project || ""));
      card.addEventListener("click", () => {
        state.draft.video = item;
        D().writeLastVideo(item);
        if (!state.draft.title) state.draft.title = item.name.replace(/\.[^.]+$/, "");
        $("#cTitle").value = state.draft.title;
        closePick();
        renderVideoSlot();
        syncGoButtons();
      });
      grid.appendChild(card);
    });
    body.appendChild(grid);
    if (state.pick.items.length > 240) body.appendChild(el("p", "ws-hint", `共 ${state.pick.items.length} 条，只显示前 240 条。`));
  }

  function openFolder(v) {
    fetch("/__open_folder", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Manshiguang-Action": "open-folder" },
      body: JSON.stringify({ folder: String(v.path).replace(/\//g, "\\") }),
    })
      .then((r) => r.json())
      .then((data) => toast(data.ok ? "已打开所在目录" : `打开失败：${data.error || "未知错误"}`, !data.ok))
      .catch((e) => toast(`打开失败：${e.message}`, true));
  }

  /* ===== 去发布 ===== */
  function goPublish(draft, btn) {
    const accounts = draft.accounts.map((id) => state.accounts.find((a) => a.id === id)).filter(Boolean);
    if (!draft.video) { toast("先选一条视频", true); return; }
    if (!accounts.length) { toast("先勾一个平台账号", true); return; }
    const text = D().composeText(draft);
    const target = accounts[0];
    const url = target.upload || (D().PLATFORMS.find((p) => p.id === target.platform) || {}).upload || "";
    copyText(text, btn, () => showTextModal("文案没能自动复制，手动全选复制", text));
    let opened = false;
    if (url) {
      const w = window.open(url, "_blank", "noopener");
      opened = !!w;
      if (!opened) toast(`弹窗被拦：手动打开 ${url}`, true);
    } else {
      toast("该账号没填上传页地址，去「账号管理」补上", true);
    }
    const via = draft.publishedVia || [];
    if (!via.includes(target.id)) via.push(target.id);
    draft.publishedVia = via;
    draft.publishedAt = Date.now();
    D().addHistory({
      draftId: draft.id, title: draft.title || draft.video.name,
      platform: target.platform, accountId: target.id, accountName: target.name,
      videoName: draft.video.name, path: draft.video.path || "", action: opened ? "opened" : "copied",
    });
    state.history = D().loadHistory();
    const r = D().upsertDraft(draft);
    if (!r.ok) toast("保存失败：浏览器存储不可用", true);
    state.drafts = D().loadDrafts();
    showGuide(target, draft, opened);
    renderTabs();
    renderHistory();
    renderDrafts();
    renderCalendar();
  }

  function showGuide(account, draft, opened) {
    const box = $("#goGuide");
    box.hidden = false;
    const plat = D().platformLabel(account.platform);
    box.innerHTML = `
      <strong>${esc(opened ? plat + " 上传页已在新标签打开" : plat + " 文案已复制")}，接下来手动三步：</strong>
      <ol>
        <li>把视频拖进上传框：<code>${esc(draft.video.name)}</code>（${esc(fmtBytes(draft.video.size))}）</li>
        <li>标题与简介粘贴刚复制的文案；话题在平台上传页里点「+话题」补</li>
        <li>发完回本页点「记为已发」补时间，或改排期继续备下一条</li>
      </ol>
      <p class="dc-line">浏览器不允许本站把文件直接塞进平台上传框，也不读平台登录态——这一段只能手点。</p>`;
  }

  function showTextModal(title, text) {
    $("#textTitle").textContent = title;
    const ta = $("#textArea");
    ta.value = text;
    $("#textModal").hidden = false;
    window.setTimeout(() => { ta.focus(); ta.select(); }, 60);
  }

  /* ===== AI 写简介 ===== */
  async function aiDesc() {
    const gen = GEN();
    if (!gen) { toast("文本生成模块未加载", true); return; }
    const btn = $("#cAi");
    const d = state.draft;
    const v = d.video;
    if (!v) { toast("先选视频，AI 按文件名和已有信息写", true); return; }
    btn.disabled = true;
    btn.textContent = "AI 写简介中…";
    const ctrl = new AbortController();
    try {
      const base = (v.name || "").replace(/\.[^.]+$/, "");
      const out = await gen.generate({
        system: "你是短视频运营。给一条视频写发布用的标题与简介：标题≤20字（不带书名号），简介 60-110 字，口语、不堆形容词、不写「本期视频」这类套话，末尾给 4 个话题词。严格三行输出：第一行 标题：xxx，第二行 简介：xxx，第三行 话题：a b c d。",
        user: `视频文件名：${base}\n已有标题：${d.title || "（无）"}\n已有简介：${d.desc || "（无）"}\n备注：${d.note || "（无）"}`,
        signal: ctrl.signal,
        maxTokens: 600,
      });
      const text = String((out && out.content) || "");
      const t = text.match(/标题[：:]\s*(.+)/);
      const s = text.match(/简介[：:]\s*([\s\S]+?)(?=\n\s*话题[：:]|$)/);
      const g = text.match(/话题[：:]\s*(.+)/);
      if (t && !d.title) d.title = t[1].trim().slice(0, 40);
      if (s) d.desc = s[1].trim().slice(0, 400);
      if (g) d.tags = g[1].trim().replace(/#/g, "").slice(0, 120);
      $("#cTitle").value = d.title;
      $("#cDesc").value = d.desc;
      $("#cTags").value = d.tags;
      $("#descCount").textContent = `${d.desc.length} 字`;
      toast("已写入，不满意可手改");
    } catch (e) {
      toast((e && e.message) || "生成失败", true);
    } finally {
      btn.disabled = false;
      btn.textContent = "AI 写简介";
    }
  }

  /* ===== 草稿箱 ===== */
  function renderDrafts() {
    const grid = $("#draftGrid");
    grid.className = `ws-grid grid-${state.size}`;
    grid.innerHTML = "";
    const list = state.drafts;
    if (!list.length) {
      grid.innerHTML = '<div class="ws-empty" style="grid-column:1/-1">还没有草稿。在「视频发布」里选片填文案，点「存草稿」就进这里。</div>';
      return;
    }
    list.forEach((d) => grid.appendChild(draftCard(d)));
  }
  function editDraft(d) {
    state.draft = { ...D().newDraft(), ...d };
    switchTab("compose");
  }
  function draftCard(d) {
    const card = el("article", "ws-card");
    card.dataset.draft = d.id;
    const status = D().draftStatus(d);
    const top = el("div", "dc-top");
    top.appendChild(el("span", "dc-title", d.title || d.video?.name || "未命名"));
    top.appendChild(el("span", `badge ${status}`, status === "published" ? "已发" : status === "scheduled" ? "已排期" : "草稿"));
    const del = el("button", "dc-del");
    del.type = "button";
    del.title = "删除草稿";
    del.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#s-icon-trash"></use></svg>';
    del.addEventListener("click", () => askConfirm("删除草稿", `删掉「${d.title || d.video?.name || "未命名"}」？文件本身不动。`, () => {
      const r = D().removeDraft(d.id);
      state.drafts = r.list;
      if (state.draft.id === d.id) state.draft = D().newDraft();
      renderDrafts();
      renderTabs();
      renderCalendar();
      toast("已删除草稿");
    }));
    top.appendChild(del);
    card.appendChild(top);

    if (d.video) {
      const v = el("div", "dc-video");
      v.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#s-icon-play"></use></svg>';
      v.appendChild(el("span", "", d.video.name));
      card.appendChild(v);
    } else card.appendChild(el("div", "dc-video", "没挂视频"));
    if (d.video && d.video.src === "local") card.appendChild(el("div", "dc-line", "本地文件：刷新后需重选"));
    if (d.scheduleDate) card.appendChild(el("div", "dc-line", `排期 ${d.scheduleDate}`));
    if (d.publishedAt) card.appendChild(el("div", "dc-line", `已发 ${fmtWhen(d.publishedAt)} · ${d.publishedVia.map((id) => { const a = state.accounts.find((x) => x.id === id); return a ? D().platformLabel(a.platform) : "平台"; }).join("、")}`));
    const tags = String(d.tags || "").split(/[\s,，、#]+/).filter(Boolean);
    if (tags.length) {
      const row = el("div", "dc-tags");
      tags.slice(0, 6).forEach((t) => row.appendChild(el("span", "dc-tag", `#${t}`)));
      card.appendChild(row);
    }
    if (d.desc) card.appendChild(el("p", "dc-desc", d.desc));

    const acts = el("div", "dc-actions");
    const edit = el("button", "mini-btn", "编辑");
    edit.type = "button";
    edit.addEventListener("click", () => editDraft(d));
    acts.appendChild(edit);
    const go = el("button", "mini-btn is-go", "去发布");
    go.type = "button";
    go.disabled = !d.video || !d.accounts.length;
    go.addEventListener("click", () => goPublish(d, go));
    acts.appendChild(go);
    const cp = el("button", "mini-btn", "复制文案");
    cp.type = "button";
    cp.addEventListener("click", () => copyText(D().composeText(d), cp, () => showTextModal("手动复制文案", D().composeText(d))));
    acts.appendChild(cp);
    card.appendChild(acts);
    return card;
  }

  function saveDraft() {
    const d = state.draft;
    d.title = $("#cTitle").value.trim();
    d.desc = $("#cDesc").value;
    d.tags = $("#cTags").value;
    d.scheduleDate = $("#cDate").value || "";
    d.note = $("#cNote").value;
    if (!d.title && !d.video) { toast("标题和视频至少有一个", true); return; }
    const r = D().upsertDraft(d);
    if (!r.ok) { toast("保存失败：浏览器存储不可用（隐私模式？）", true); return; }
    state.drafts = r.list;
    renderDrafts();
    renderTabs();
    renderCalendar();
    toast("已存进草稿箱");
  }
  function newDraft() {
    state.draft = D().newDraft();
    ["#cTitle", "#cDesc", "#cTags", "#cDate", "#cNote"].forEach((s) => { const n = $(s); if (n) n.value = ""; });
    $("#goGuide").hidden = true;
    renderCompose();
    syncGoButtons();
    switchTab("compose");
  }

  /* ===== 发布历史 ===== */
  function renderHistory() {
    const box = $("#histList");
    box.innerHTML = "";
    if (!state.history.length) {
      box.innerHTML = '<div class="ws-empty">还没有发布记录。每次点「去发布」会在这里留一行。</div>';
      return;
    }
    state.history.forEach((h) => {
      const row = el("div", "hst-row");
      row.appendChild(el("span", "hst-plat", D().platformLabel(h.platform)));
      row.appendChild(el("span", "hst-title", h.title || "（无标题）"));
      row.appendChild(el("span", "hst-file", h.videoName || ""));
      row.appendChild(el("span", "hst-ago", fmtAgo(h.at)));
      const acts = el("div", "hst-acts");
      const cp = el("button", "mini-btn", "复制文案");
      cp.type = "button";
      cp.addEventListener("click", () => {
        const d = state.drafts.find((x) => x.id === h.draftId);
        const text = d ? D().composeText(d) : h.title || "";
        copyText(text, cp, () => showTextModal("手动复制文案", text));
      });
      acts.appendChild(cp);
      const again = el("button", "mini-btn", "转成新草稿");
      again.type = "button";
      again.addEventListener("click", () => {
        const src = state.drafts.find((x) => x.id === h.draftId);
        state.draft = D().newDraft({
          title: src?.title || h.title || "", desc: src?.desc || "", tags: src?.tags || "",
          video: src?.video || (h.path ? { src: "canvas", path: h.path, name: h.videoName || h.path.split("/").pop() } : null),
          accounts: [h.accountId].filter(Boolean),
        });
        switchTab("compose");
        toast("已带进备稿台，改完再发");
      });
      acts.appendChild(again);
      const del = el("button", "mini-btn is-danger", "删记录");
      del.type = "button";
      del.addEventListener("click", () => {
        const r = D().removeHistory(h.id);
        state.history = r.list;
        renderHistory();
        renderTabs();
      });
      acts.appendChild(del);
      row.appendChild(acts);
      box.appendChild(row);
    });
  }

  /* ===== 发布日历 ===== */
  function renderCalendar() {
    const grid = $("#calGrid");
    grid.innerHTML = "";
    ["一", "二", "三", "四", "五", "六", "日"].forEach((w) => grid.appendChild(el("div", "cal-dow", `周${w}`)));
    const today = D().today();
    const cells = D().buildMonth(state.cal.y, state.cal.m);
    const byDate = new Map();
    const push = (key, val) => { if (!byDate.has(key)) byDate.set(key, []); byDate.get(key).push(val); };
    state.drafts.forEach((d) => {
      if (d.scheduleDate) push(d.scheduleDate, { text: d.title || d.video?.name || "未命名", published: false });
      if (d.publishedAt) push(new Date(d.publishedAt).toLocaleDateString("en-CA"), { text: d.title || d.video?.name || "未命名", published: true });
    });
    state.history.forEach((h) => push(new Date(h.at).toLocaleDateString("en-CA"), { text: `${D().platformLabel(h.platform)}｜${h.title || h.videoName || ""}`, published: true }));
    cells.forEach((c) => {
      const cell = el("button", `cal-cell${c.inMonth ? "" : " out"}${c.key === today ? " is-today" : ""}`);
      cell.type = "button";
      cell.appendChild(el("span", "cal-day", String(c.day)));
      const items = byDate.get(c.key) || [];
      items.slice(0, 3).forEach((it) => cell.appendChild(el("span", `cal-item${it.published ? " published" : ""}`, it.text)));
      if (items.length > 3) cell.appendChild(el("span", "cal-more", `+${items.length - 3}`));
      cell.addEventListener("click", () => {
        $("#cDate").value = c.key;
        state.draft.scheduleDate = c.key;
        const r = D().upsertDraft({ ...state.draft, title: $("#cTitle").value.trim(), desc: $("#cDesc").value, tags: $("#cTags").value, note: $("#cNote").value });
        state.drafts = r.list;
        renderCalendar();
        renderDrafts();
        renderTabs();
        toast(`${c.key} 已设为当前稿排期`);
      });
      grid.appendChild(cell);
    });
    $("#calMonth").textContent = `${state.cal.y} 年 ${state.cal.m + 1} 月`;
  }
  function shiftMonth(delta) {
    const d = new Date(state.cal.y, state.cal.m + delta, 1);
    state.cal = { y: d.getFullYear(), m: d.getMonth() };
    renderCalendar();
  }

  /* ===== 账号管理 ===== */
  function renderAccounts() {
    const grid = $("#acctGrid");
    grid.className = `ws-grid grid-${state.size}`;
    grid.innerHTML = "";
    if (!state.accounts.length) {
      grid.innerHTML = '<div class="ws-empty" style="grid-column:1/-1">还没有账号。这里只登记平台昵称与上传页地址，不存密码、不接平台授权。</div>';
      return;
    }
    state.accounts.forEach((a) => {
      const card = el("article", "ws-card");
      const top = el("div", "dc-top");
      top.appendChild(el("span", "dc-title", a.name || "（未命名）"));
      top.appendChild(el("span", "badge", D().platformLabel(a.platform)));
      card.appendChild(top);
      if (a.upload) card.appendChild(el("div", "dc-line", a.upload));
      if (a.home) card.appendChild(el("div", "dc-line", a.home));
      if (a.note) card.appendChild(el("p", "dc-desc", a.note));
      const acts = el("div", "dc-actions");
      const open = el("button", "mini-btn", "打开上传页");
      open.type = "button";
      open.disabled = !a.upload;
      open.addEventListener("click", () => window.open(a.upload, "_blank", "noopener"));
      acts.appendChild(open);
      const edit = el("button", "mini-btn", "编辑");
      edit.type = "button";
      edit.addEventListener("click", () => openAccountModal(a));
      acts.appendChild(edit);
      const del = el("button", "mini-btn is-danger", "删除");
      del.type = "button";
      del.addEventListener("click", () => askConfirm("删除账号", `删掉「${a.name || D().platformLabel(a.platform)}」？已存草稿里对它的勾选会一起失效。`, () => {
        const r = D().removeAccount(a.id);
        state.accounts = r.list;
        renderAccounts();
        renderAccountChips();
        renderTabs();
        toast("已删除");
      }));
      acts.appendChild(del);
      card.appendChild(acts);
      grid.appendChild(card);
    });
  }
  function openAccountModal(account) {
    state.editingAccount = account ? { ...account } : D().newAccount();
    const a = state.editingAccount;
    $("#acctTitle").textContent = account ? "编辑账号" : "添加账号";
    const sel = $("#afPlatform");
    sel.innerHTML = D().PLATFORMS.map((p) => `<option value="${p.id}">${esc(p.label)}</option>`).join("");
    sel.value = a.platform;
    $("#afName").value = a.name;
    $("#afUpload").value = a.upload;
    $("#afHome").value = a.home;
    $("#afNote").value = a.note;
    $("#acctModal").hidden = false;
    window.setTimeout(() => $("#afName").focus(), 60);
  }
  function saveAccount() {
    const a = state.editingAccount;
    a.platform = $("#afPlatform").value;
    a.name = $("#afName").value.trim();
    a.upload = $("#afUpload").value.trim();
    a.home = $("#afHome").value.trim();
    a.note = $("#afNote").value.trim();
    if (!a.name) { toast("填个昵称", true); return; }
    const r = D().upsertAccount(a);
    if (!r.ok) { toast("保存失败：浏览器存储不可用", true); return; }
    state.accounts = r.list;
    $("#acctModal").hidden = true;
    renderAccounts();
    renderAccountChips();
    renderTabs();
    toast("已保存");
  }

  /* ===== 确认弹层（原生 confirm 在 iframe 里被静默吞） ===== */
  let confirmOk = null;
  function askConfirm(title, text, onYes) {
    $("#confirmTitle").textContent = title;
    $("#confirmText").textContent = text;
    confirmOk = onYes;
    $("#confirmModal").hidden = false;
  }
  function settleConfirm(yes) {
    $("#confirmModal").hidden = true;
    const fn = confirmOk;
    confirmOk = null;
    if (yes && fn) fn();
  }

  /* ===== 切分区 ===== */
  function switchTab(id) {
    state.tab = id;
    D().writeTab(id);
    renderTabs();
    if (id === "overview") renderOverview();
    if (id === "calendar") renderCalendar();
    if (id === "compose") renderCompose();
  }

  function setupSize() {
    document.querySelectorAll(".grid-size-btn").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.size === state.size);
      b.addEventListener("click", () => {
        state.size = b.dataset.size;
        D().writeSize(state.size);
        document.querySelectorAll(".grid-size-btn").forEach((x) => x.classList.toggle("is-active", x === b));
        renderDrafts();
        renderAccounts();
      });
    });
  }

  function setupEvents() {
    $("#pubTabs").addEventListener("click", (e) => {
      const b = e.target.closest("[data-tab]");
      if (b) switchTab(b.dataset.tab);
    });
    ["#cTitle", "#cDesc", "#cTags", "#cNote"].forEach((s) => $(s).addEventListener("input", (e) => {
      const key = { "#cTitle": "title", "#cDesc": "desc", "#cTags": "tags", "#cNote": "note" }[s];
      state.draft[key] = e.target.value;
      if (s === "#cDesc") $("#descCount").textContent = `${e.target.value.length} 字`;
    }));
    $("#cDate").addEventListener("change", (e) => { state.draft.scheduleDate = e.target.value; });
    $("#cSave").addEventListener("click", saveDraft);
    $("#cNew").addEventListener("click", newDraft);
    $("#cGo").addEventListener("click", (e) => goPublish(state.draft, e.currentTarget));
    $("#cAi").addEventListener("click", aiDesc);
    $("#cCopy").addEventListener("click", (e) => copyText(D().composeText(state.draft), e.currentTarget, () => showTextModal("手动复制文案", D().composeText(state.draft))));
    $("#cDrafts").addEventListener("click", () => switchTab("drafts"));

    $("#pickClose").addEventListener("click", closePick);
    $("#pickLocal").addEventListener("click", pickLocal);
    $("#textClose").addEventListener("click", () => { $("#textModal").hidden = true; });
    $("#textCopy").addEventListener("click", (e) => copyText($("#textArea").value, e.currentTarget));

    $("#acctNew").addEventListener("click", () => openAccountModal(null));
    $("#acctSeed").addEventListener("click", () => {
      const r = D().seedAccounts();
      state.accounts = r.list;
      renderAccounts();
      renderAccountChips();
      renderTabs();
      toast(r.added.length ? `已铺 ${r.added.length} 个常用平台，昵称改成你自己的` : "常用平台都已在列表里");
    });
    $("#acctClose").addEventListener("click", () => { $("#acctModal").hidden = true; });
    $("#acctSave").addEventListener("click", saveAccount);

    $("#calPrev").addEventListener("click", () => shiftMonth(-1));
    $("#calNext").addEventListener("click", () => shiftMonth(1));
    $("#calToday").addEventListener("click", () => { state.cal = { y: new Date().getFullYear(), m: new Date().getMonth() }; renderCalendar(); });

    $("#confirmYes").addEventListener("click", () => settleConfirm(true));
    $("#confirmNo").addEventListener("click", () => settleConfirm(false));
    $("#refreshBtn").addEventListener("click", () => { FSA()?.dispose(); state.pick.loaded = false; state.media.loaded = false; boot(true); });

    document.querySelectorAll("#sec-overview [data-go]").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.go)));
    $("#ovRescan").addEventListener("click", () => { FSA()?.dispose(); state.media.loaded = false; renderOverview(); });

    [$("#pickModal"), $("#textModal"), $("#acctModal")].forEach((m) => m.addEventListener("click", (e) => { if (e.target === m) m.hidden = true; }));
    $("#confirmModal").addEventListener("click", (e) => { if (e.target === $("#confirmModal")) settleConfirm(false); });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (!$("#confirmModal").hidden) settleConfirm(false);
      else if (!$("#acctModal").hidden) $("#acctModal").hidden = true;
      else if (!$("#textModal").hidden) $("#textModal").hidden = true;
      else if (!$("#pickModal").hidden) closePick();
    });
  }

  async function boot(force) {
    state.drafts = D().loadDrafts();
    state.accounts = D().loadAccounts();
    state.history = D().loadHistory();
    setupSize();
    renderTabs();
    renderDrafts();
    renderHistory();
    renderCalendar();
    renderAccounts();
    await renderCompose();
    syncGoButtons();
    if (force) toast("已刷新");
  }

  setupEvents();
  boot();
})();
