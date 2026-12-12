// 任务与成片 · 视图层（M1：汇总视图；队列/导出为后续接入占位）。
// 数据/扫描全在 tasks-data.js（纯逻辑），本文件只碰 DOM。
(() => {
  "use strict";

  const FS = window.__MS_STORY_FS__;
  const RENDER = window.__MS_STORY_RENDER__;
  const DATA = window.__MS_TASKS_DATA__;

  const body = document.getElementById("tasksBody");
  const toastEl = document.getElementById("tasksToast");
  const tabsEl = document.getElementById("tabs");
  const refreshBtn = document.getElementById("refreshBtn");

  const state = { view: "summary", projects: [], loading: false, open: new Set(), error: "" };

  let toastTimer = null;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2600);
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function icon(id, cls) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "icon " + (cls || ""));
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#" + id);
    svg.appendChild(use);
    return svg;
  }

  // ---- 扫描 ----
  async function scan() {
    if (!FS || !RENDER || !DATA) {
      state.error = "依赖模块未加载，请刷新页面重试";
      render();
      return;
    }
    state.loading = true;
    state.error = "";
    render();
    try {
      state.projects = await DATA.scanAll(FS, RENDER, {});
    } catch (e) {
      state.error = (e && e.message) || String(e);
      state.projects = [];
    } finally {
      state.loading = false;
      render();
    }
  }

  // ---- 完成度小块（createElement 构造，杜绝文件名注入）----
  // showLabel：卡片已有统一表头行时，行内不再重复 4 个小标签（label 进 aria）
  function colNode(col, showLabel) {
    const wrap = el("div", "col");
    if (showLabel) wrap.appendChild(el("span", "col-label", col.label));
    const bar = el("div", "col-bar");
    const fill = el("div", "col-fill");
    if (col.total === 0) {
      fill.classList.add("none"); // 无数据＝空槽，绝不画满条（旧版误显 100% 灰）
    } else if (col.done === 0) {
      fill.style.width = "0%"; // 真 0 进度＝空槽
    } else {
      fill.style.width = Math.max(4, Math.round((col.done / col.total) * 100)) + "%";
      if (col.done < col.total) fill.classList.add("part");
    }
    bar.appendChild(fill);
    wrap.appendChild(bar);
    const num = el("span", "col-num");
    if (col.total === 0) num.textContent = "无";
    else num.textContent = col.done + "/" + col.total;
    if (col.warn) {
      num.appendChild(document.createTextNode(" "));
      num.appendChild(el("span", "warn", "⚠" + (col.note || "")));
    }
    wrap.appendChild(num);
    if (!showLabel) wrap.setAttribute("aria-label", col.label + " " + num.textContent);
    return wrap;
  }

  function epHeadRow() {
    const row = el("div", "ep-row ep-head");
    row.appendChild(el("span", "ep-name", "集"));
    ["剧本", "分镜", "资产图", "成片"].forEach((t) => row.appendChild(el("span", "col-label", t)));
    return row;
  }

  function epRow(proj, ep) {
    const row = el("div", "ep-row");
    row.appendChild(el("span", "ep-name", ep.name));
    DATA.judgeEpisode(ep).columns.forEach((c) => {
      const hasArtifacts = (c.key === "assets" || c.key === "video") && ep[c.key === "assets" ? "assetTotal" : "videoTotal"] > 0;
      row.appendChild(hasArtifacts ? artifactEntry(proj, ep, c) : colNode(c, false));
    });
    return row;
  }

  // 产物入口卡：一眼可见「可点」——常驻边框 + 图标 + 计数 + 「查看」引导，hover 抬升。
  function artifactEntry(proj, ep, c) {
    const isVideo = c.key === "video";
    const btn = el("button", "art-entry");
    btn.type = "button";
    btn.setAttribute("aria-label", (isVideo ? "查看成片 " : "查看资产图 ") + c.done + "/" + c.total);
    if (c.done >= c.total) btn.classList.add("is-full");
    btn.appendChild(icon(isVideo ? "s-icon-play" : "s-icon-image", "art-entry-ic" + (isVideo ? " is-fill" : "")));
    const txt = el("span", "art-entry-txt");
    txt.appendChild(el("span", "art-entry-count", c.done + "/" + c.total));
    txt.appendChild(el("span", "art-entry-label", isVideo ? "看成片" : "看资产图"));
    btn.appendChild(txt);
    btn.appendChild(icon("s-icon-caret", "art-entry-go"));
    btn.addEventListener("click", (e) => { e.stopPropagation(); openArtifacts(proj, ep, c.key); });
    return btn;
  }

  // ---- 产物弹层（资产图墙 / 成片列表，点开才读 blob） ----
  let overlay = null;
  const objUrls = new Set();
  function objUrl(blob) { const u = URL.createObjectURL(blob); objUrls.add(u); return u; }
  function closeOverlay() {
    if (!overlay) return;
    overlay.remove();
    overlay = null;
    objUrls.forEach((u) => URL.revokeObjectURL(u));
    objUrls.clear();
  }

  async function blobTo(token, rel) {
    try { return await FS.readBlob(token, rel); }
    catch (e) { return { error: (e && e.message) || String(e) }; }
  }

  function mediaCell(token, dir, name, kind, cap) {
    const cell = el("div", "art-cell");
    const box = el("div", "art-box");
    box.appendChild(el("div", "art-loading", "载入…"));
    cell.appendChild(box);
    if (cap) cell.appendChild(el("div", "art-cap", cap));
    blobTo(token, `${dir}/${name}`).then((file) => {
      if (!box.isConnected) return;
      if (file.error) { box.replaceChildren(el("div", "art-err", file.error)); return; }
      box.replaceChildren();
      box.classList.add("loaded"); // 载入成功后撤占位比例，按素材自然比例显示（横竖都完整不裁）
      if (kind === "video") {
        const v = el("video");
        v.src = objUrl(file);
        v.controls = true; v.preload = "metadata"; v.playsInline = true;
        box.appendChild(v);
      } else {
        const img = el("img", "art-img");
        img.src = objUrl(file);
        img.alt = cap || name;
        img.addEventListener("click", () => {
          const zoom = el("div", "art-zoom");
          const big = el("img");
          big.src = img.src;
          big.addEventListener("click", () => zoom.remove());
          zoom.appendChild(big);
          zoom.addEventListener("click", (e) => { if (e.target === zoom) zoom.remove(); });
          overlay.appendChild(zoom);
        });
        box.appendChild(img);
      }
    });
    return cell;
  }

  function versionRow(token, dir, id, names, kind, title) {
    const row = el("div", "art-row");
    const head = el("div", "art-row-head");
    head.appendChild(el("span", "art-id", id));
    if (title) head.appendChild(el("span", "art-title", title));
    row.appendChild(head);
    const strip = el("div", "art-strip");
    names.forEach((n) => strip.appendChild(mediaCell(token, dir, n, kind, names.length > 1 ? n : "")));
    row.appendChild(strip);
    return row;
  }

  function section(host, label, count) {
    const h = el("div", "art-sec");
    h.appendChild(el("span", null, label));
    if (count != null) h.appendChild(el("span", "art-sec-n", String(count)));
    host.appendChild(h);
    return h;
  }

  function openArtifacts(proj, ep, key) {
    closeOverlay();
    overlay = el("div", "art-overlay");
    const modal = el("div", "art-modal");
    const head = el("div", "art-head");
    head.appendChild(el("strong", null, `${proj.name} · ${ep.name} · ${key === "assets" ? "资产图" : "成片"}`));
    const close = el("button", "art-close", "关闭");
    close.addEventListener("click", closeOverlay);
    head.appendChild(close);
    modal.appendChild(head);

    const bodyEl = el("div", "art-body");
    modal.appendChild(bodyEl);
    overlay.appendChild(modal);
    overlay.addEventListener("click", (e) => { if (e.target === overlay) closeOverlay(); });
    document.body.appendChild(overlay);

    if (key === "video") {
      const g = DATA.groupVideos(ep);
      const autoIds = Object.keys(g.auto), manIds = Object.keys(g.manual);
      const missing = (ep.unitIds || []).filter((id) => !g.auto[id] && !g.manual[id]);
      if (autoIds.length) {
        section(bodyEl, "出片", autoIds.length);
        autoIds.forEach((id) => bodyEl.appendChild(versionRow(proj.token, DATA.videoDir(ep.name, false), id, g.auto[id], "video", ep.unitTitles[id])));
      }
      if (manIds.length) {
        section(bodyEl, "手动出片", manIds.length);
        manIds.forEach((id) => bodyEl.appendChild(versionRow(proj.token, DATA.videoDir(ep.name, true), id, g.manual[id], "video", ep.unitTitles[id])));
      }
      if (missing.length) {
        section(bodyEl, "未出片", missing.length);
        bodyEl.appendChild(el("div", "art-missing", missing.map((id) => id + (ep.unitTitles[id] ? " " + ep.unitTitles[id] : "")).join("、")));
      }
      if (!autoIds.length && !manIds.length && !missing.length) bodyEl.appendChild(el("div", "art-missing", "没有分镜单元，无从出片。"));
    } else {
      const g = DATA.groupAssets(ep);
      const ids = ep.assetIds || [];
      const hit = ids.filter((id) => g[id]);
      const miss = ids.filter((id) => !g[id]);
      if (hit.length) {
        section(bodyEl, "已出图", hit.length);
        const grid = el("div", "art-grid");
        hit.forEach((id) => g[id].forEach((n) => grid.appendChild(mediaCell(proj.token, DATA.assetDir(ep.name), n, "img", `${id}${g[id].length > 1 ? " · " + n : ""}${ep.assetNames[id] ? " " + ep.assetNames[id] : ""}`))));
        bodyEl.appendChild(grid);
      }
      if (miss.length) {
        section(bodyEl, "缺图", miss.length);
        bodyEl.appendChild(el("div", "art-missing", miss.map((id) => id + (ep.assetNames[id] ? " " + ep.assetNames[id] : "")).join("、")));
      }
      if (!ids.length) bodyEl.appendChild(el("div", "art-missing", "没有资产清单（先跑资产提取）。"));
    }
  }

  function projCard(p) {
    const card = el("div", "proj");
    if (state.open.has(p.token)) card.classList.add("is-open");

    const head = el("div", "proj-head");
    head.appendChild(icon("s-icon-caret", "proj-caret"));
    head.appendChild(el("span", "proj-name", p.name));

    // 汇总徽标：未授权/错误/齐集数
    let badgeCls = "ok", badgeText = "";
    if (p.noAuth) { badgeCls = "warn"; badgeText = "授权待确认"; }
    else if (p.error) { badgeCls = "bad"; badgeText = "扫描失败"; }
    else {
      const judged = p.episodes.map((e) => DATA.judgeEpisode(e));
      const done = judged.filter((j) => j.allDone).length;
      badgeText = judged.length ? `${done}/${judged.length} 集齐` : "0 集";
      badgeCls = judged.length === 0 ? "warn" : (done === judged.length ? "ok" : "warn");
    }
    const badge = el("span", "proj-badge " + badgeCls, badgeText);
    head.appendChild(badge);

    const panel = el("div", "proj-panel");
    const pad = el("div", "proj-panel-pad");
    if (p.noAuth) {
      pad.appendChild(el("div", "proj-state", "该项目尚未授权，请在剧情导演台里打开一次以授权目录。"));
    } else if (p.error) {
      pad.appendChild(el("div", "proj-state err", "扫描失败：" + p.error));
    } else if (!p.episodes.length) {
      pad.appendChild(el("div", "proj-state", "还没有剧集（导入小说会自动建集）。"));
    } else {
      pad.appendChild(epHeadRow());
      p.episodes.forEach((ep) => pad.appendChild(epRow(p, ep)));
    }
    panel.appendChild(pad);

    head.addEventListener("click", () => {
      if (state.open.has(p.token)) state.open.delete(p.token);
      else state.open.add(p.token);
      card.classList.toggle("is-open");
    });

    card.append(head, panel);
    return card;
  }

  function soonView(title, desc) {
    const inner = el("div", "tasks-inner");
    const card = el("div", "soon-card");
    card.appendChild(el("h3", null, title));
    card.appendChild(el("p", null, desc));
    inner.appendChild(card);
    return inner;
  }

  function summaryView() {
    const inner = el("div", "tasks-inner");
    inner.appendChild(el("p", "head-note", "按项目汇总每集 剧本 / 分镜 / 资产图 / 成片 的产出进度。点项目展开看每集，点「资产图 / 成片」列看具体产物。"));
    if (state.loading) {
      inner.appendChild(el("div", "empty", "扫描中…"));
      return inner;
    }
    if (state.error) {
      inner.appendChild(el("div", "empty", "扫描失败：" + state.error));
      return inner;
    }
    if (!state.projects.length) {
      const e = el("div", "empty");
      e.appendChild(icon("s-icon-folder"));
      e.appendChild(el("div", null, "还没有项目。先在剧情导演台添加并授权项目。"));
      inner.appendChild(e);
      return inner;
    }
    state.projects.forEach((p) => inner.appendChild(projCard(p)));
    return inner;
  }

  function render() {
    closeOverlay();
    body.replaceChildren();
    if (state.view === "queue") {
      body.appendChild(soonView("任务队列", "跨工作区的生成任务总览（进行中/失败）将在后续版本接入。"));
      return;
    }
    if (state.view === "export") {
      body.appendChild(soonView("导出成片", "镜头清单 + 分段素材下载将在后续版本接入（浏览器端不做视频拼接）。"));
      return;
    }
    body.appendChild(summaryView());
  }

  // ---- 事件 ----
  tabsEl.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-view]");
    if (!btn) return;
    state.view = btn.dataset.view;
    [...tabsEl.querySelectorAll("button")].forEach((b) => b.classList.toggle("is-active", b === btn));
    render();
  });
  refreshBtn.addEventListener("click", () => { scan(); toast("已重新扫描"); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeOverlay(); });

  scan();
})();
