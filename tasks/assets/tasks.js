// 任务与成片 · 视图层（汇总即首页：统计条 + 项目卡管道徽标 + 产物弹层）。
// 数据/扫描全在 tasks-data.js（纯逻辑），本文件只碰 DOM。
(() => {
  "use strict";

  const FS = window.__MS_STORY_FS__;
  const RENDER = window.__MS_STORY_RENDER__;
  const DATA = window.__MS_TASKS_DATA__;

  const body = document.getElementById("tasksBody");
  const toastEl = document.getElementById("tasksToast");
  const refreshBtn = document.getElementById("refreshBtn");
  const foldBtn = document.getElementById("foldBtn");

  const state = { projects: [], loading: false, open: new Set(), error: "" };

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

  // 项目卡头部四段管道徽标：剧本/分镜/资产图/成片 全局计数，一眼看出卡在哪环。
  const PIPE_LABELS = { script: "剧本", board: "分镜", assets: "图", video: "片" };
  function pipeBadge(cols) {
    const wrap = el("span", "pipe");
    ["script", "board", "assets", "video"].forEach((k) => {
      const c = cols[k], chip = el("span", "pipe-chip");
      const cls = c.total === 0 ? "none" : c.done >= c.total ? "ok" : c.done === 0 ? "zero" : "part";
      chip.classList.add(cls);
      chip.appendChild(el("i", null, PIPE_LABELS[k]));
      chip.appendChild(el("b", null, c.total === 0 ? "–" : c.done + "/" + c.total));
      chip.title = (c.total === 0 ? "无" : c.done + "/" + c.total) + " " + (k === "assets" ? "资产图" : k === "video" ? "成片" : PIPE_LABELS[k]);
      wrap.appendChild(chip);
    });
    return wrap;
  }

  function projCard(p) {
    const card = el("div", "proj");
    if (state.open.has(p.token)) card.classList.add("is-open");

    const head = el("div", "proj-head");
    head.appendChild(icon("s-icon-caret", "proj-caret"));
    head.appendChild(el("span", "proj-name", p.name));

    let badgeCls = "ok", badgeText = "";
    if (p.noAuth) { badgeCls = "warn"; badgeText = "未授权"; }
    else if (p.error) { badgeCls = "bad"; badgeText = "扫描失败"; }
    else if (!p.episodes.length) { badgeCls = "none"; badgeText = "0 集"; card.classList.add("is-empty"); }
    else {
      const s = DATA.projectStats(p);
      head.appendChild(pipeBadge(s.cols));
      badgeText = `${s.doneEps}/${s.eps} 集齐`;
      badgeCls = s.doneEps === s.eps ? "ok" : "warn";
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

  // 全局统计条：项目/集/资产图/成片，四格大数。
  function statsBar(projects) {
    const agg = { projects: projects.length, eps: 0, doneEps: 0, assets: { done: 0, total: 0 }, video: { done: 0, total: 0 } };
    projects.forEach((p) => {
      if (p.noAuth || p.error) return;
      const s = DATA.projectStats(p);
      agg.eps += s.eps; agg.doneEps += s.doneEps;
      agg.assets.done += s.cols.assets.done; agg.assets.total += s.cols.assets.total;
      agg.video.done += s.cols.video.done; agg.video.total += s.cols.video.total;
    });
    const bar = el("div", "stat-bar");
    const cell = (label, html, sub) => {
      const c = el("div", "stat-cell");
      const num = el("div", "stat-num");
      num.innerHTML = html; // 仅数字与固定 span 模板，无外部文本
      c.appendChild(num);
      c.appendChild(el("div", "stat-lab", label));
      if (sub) c.appendChild(el("div", "stat-sub", sub));
      bar.appendChild(c);
    };
    cell("项目", String(agg.projects));
    cell("集", `${agg.doneEps}<span class="stat-of">/${agg.eps}</span>`, "集齐");
    cell("资产图", agg.assets.total ? `${agg.assets.done}<span class="stat-of">/${agg.assets.total}</span>` : "–", agg.assets.total ? `缺 ${agg.assets.total - agg.assets.done}` : "无清单");
    cell("成片", agg.video.total ? `${agg.video.done}<span class="stat-of">/${agg.video.total}</span>` : "–", agg.video.total ? `待出 ${agg.video.total - agg.video.done}` : "无分镜");
    return bar;
  }

  function summaryView() {
    const inner = el("div", "tasks-inner");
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
    inner.appendChild(statsBar(state.projects));
    inner.appendChild(el("p", "head-note", "点项目展开看每集；点「资产图 / 成片」列看具体产物。"));
    state.projects.forEach((p) => inner.appendChild(projCard(p)));
    return inner;
  }

  function render() {
    closeOverlay();
    body.replaceChildren();
    body.appendChild(summaryView());
  }

  // ---- 事件 ----
  foldBtn.addEventListener("click", () => {
    const withEps = state.projects.filter((p) => !p.noAuth && !p.error && p.episodes.length);
    const allOpen = withEps.length && withEps.every((p) => state.open.has(p.token));
    state.open = allOpen ? new Set() : new Set(withEps.map((p) => p.token));
    render();
  });
  refreshBtn.addEventListener("click", () => { scan(); toast("已重新扫描"); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeOverlay(); });

  scan();
})();
