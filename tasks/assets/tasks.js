// 任务与成片 · 视图层（汇总＝统计条+项目卡+产物弹层；队列＝task-jobs.js 登记层的跨模块真队列）。
// 数据/扫描全在 tasks-data.js（纯逻辑），本文件只碰 DOM。
(() => {
  "use strict";

  const FS = window.__MS_STORY_FS__;
  const RENDER = window.__MS_STORY_RENDER__;
  const DATA = window.__MS_TASKS_DATA__;
  const JOBS = window.__MS_TASK_JOBS__;

  const body = document.getElementById("tasksBody");
  const toastEl = document.getElementById("tasksToast");
  const refreshBtn = document.getElementById("refreshBtn");
  const foldBtn = document.getElementById("foldBtn");
  const tabsEl = document.getElementById("tabs");

  const state = {
    view: "summary", projects: [], loading: false, open: new Set(), error: "",
    qModule: "all", qStatus: "all", qOpen: "", qComfy: {}, qProbedAt: 0,
  };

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

  /* ================= 任务队列（task-jobs.js 登记层） ================= */
  const Q_FILTERS = [
    { key: "all", label: "全部" },
    { key: "live", label: "进行中" },
    { key: "done", label: "成功" },
    { key: "failed", label: "失败" },
    { key: "stopped", label: "已停止" },
  ];
  const Q_MODULES = [
    { key: "all", label: "全部模块" },
    { key: "motion", label: "数字人视频" },
    { key: "story", label: "剧情导演台" },
    { key: "canvas", label: "画布" },
    { key: "gallery", label: "姿势库" },
    { key: "workshop", label: "图片工坊" },
    { key: "voice", label: "音色库" },
  ];

  function statusBadge(j) {
    const cls = j.stalled ? "stall" : (j.status === "done" ? "ok" : j.status === "failed" ? "bad" : j.status === "stopped" ? "stop" : "live");
    const text = j.stalled ? "已中断" : j.statusLabel;
    return el("span", "q-badge " + cls, text);
  }
  // 耗时：进行中走表（含排队），已结束定格在 endedAt-startedAt，mm:ss
  function durText(j, tick) {
    if (!JOBS) return "";
    const end = j.endedAt || (j.status === "queued" || j.status === "running" ? tick : j.startedAt);
    return JOBS.fmtDur(end - j.startedAt);
  }
  function stageNote(j, tick) {
    if (j.status === "done" || j.status === "failed" || j.status === "stopped") return j.stage || "—";
    const cf = state.qComfy[j.id];
    if (cf) return cf.running ? "生成中（ComfyUI 队列）" : `排队第 ${cf.ahead}（ComfyUI）`;
    return (j.stage || "排队中") + (j.live ? "" : "（owner 心跳断）");
  }

  function qFiltersBar() {
    const bar = el("div", "q-filters");
    const mod = el("div", "q-chipset");
    Q_MODULES.forEach((f) => {
      const b = el("button", "q-chip" + (state.qModule === f.key ? " is-on" : ""), f.label);
      b.type = "button";
      b.addEventListener("click", () => { state.qModule = f.key; renderQueue(); });
      mod.appendChild(b);
    });
    bar.appendChild(mod);
    const st = el("div", "q-chipset");
    Q_FILTERS.forEach((f) => {
      const b = el("button", "q-chip" + (state.qStatus === f.key ? " is-on" : ""), f.label);
      b.type = "button";
      b.addEventListener("click", () => { state.qStatus = f.key; renderQueue(); });
      st.appendChild(b);
    });
    bar.appendChild(st);
    const clr = el("button", "q-chip q-clear", "清除已结束");
    clr.type = "button";
    clr.addEventListener("click", () => {
      if (!window.confirm("清除全部已结束（成功/失败/已停止）任务记录？进行中任务不受影响。")) return;
      JOBS.clearFinished();
      toast("已清除已结束任务");
      renderQueue();
    });
    bar.appendChild(clr);
    return bar;
  }

  function qDetail(j) {
    const d = el("div", "q-detail");
    // 阶段步骤条
    const steps = el("div", "q-steps");
    const track = j.stages && j.stages.length ? j.stages : [{ name: "run", label: "执行", at: j.startedAt }];
    track.forEach((s, i) => {
      if (i) steps.appendChild(el("span", "q-step-arrow", "→"));
      const node = el("span", "q-step" + (i === track.length - 1 ? " is-cur" : ""), s.label || s.name);
      if (s.at) node.title = "起 " + JOBS.fmtClock(s.at) + (s.endedAt ? " · 止 " + JOBS.fmtClock(s.endedAt) : "");
      steps.appendChild(node);
    });
    d.appendChild(steps);

    const meta = [];
    if (j.meta && j.meta.backend) meta.push("后端：" + j.meta.backend);
    if (j.meta && j.meta.wf) meta.push("工作流：" + j.meta.wf);
    if (j.meta && j.meta.file) meta.push("产物：" + j.meta.file);
    if (j.stopReq) meta.push("已发停止请求");
    if (meta.length) d.appendChild(el("div", "q-meta", meta.join(" · ")));

    if (j.status === "failed" && j.error) d.appendChild(el("div", "q-err", "失败原因：" + j.error));
    if (j.stalled) d.appendChild(el("div", "q-err", "进行中但 owner 心跳超时——多半是出片页被刷新/关掉。任务已中断，产物以磁盘为准；到对应模块页可重出这段。"));

    const log = el("div", "q-log");
    (j.log || []).slice(-40).forEach((n) => {
      const line = el("p", "q-log-i " + (n.cls || ""));
      line.appendChild(el("span", "q-log-t", JOBS.fmtClock(n.t)));
      line.appendChild(el("span", null, n.text));
      log.appendChild(line);
    });
    if (!(j.log || []).length) log.appendChild(el("p", "q-log-i", "（无日志）"));
    d.appendChild(log);

    const acts = el("div", "q-acts");
    const page = (JOBS.MODULES[j.module] || {}).page;
    if (page) {
      const a = el("a", "q-btn", "去" + ((JOBS.MODULES[j.module] || {}).label || j.module) + "页");
      a.href = page; // 各页自带版本守卫，不用拼 ?v=
      a.target = "_blank";
      a.rel = "noopener";
      acts.appendChild(a);
    }
    if ((j.status === "failed" || j.status === "stopped") && page) {
      const r = el("button", "q-btn", "重试");
      r.type = "button";
      r.title = "打开" + ((JOBS.MODULES[j.module] || {}).label || j.module) + "页并登记重试：目标页会记住旧窗口，切回它时自动勾上这段，点「生成已勾段」即重跑";
      r.addEventListener("click", () => {
        JOBS.requestRetry(j.id);
        window.open(page, "_blank");
        toast("已打开" + ((JOBS.MODULES[j.module] || {}).label || j.module) + "页，切回原窗口会自动勾上这段");
        renderQueue();
      });
      acts.appendChild(r);
    } else if (j.status === "failed" || j.status === "stopped") {
      const r = el("button", "q-btn", "重跑提示");
      r.type = "button";
      r.title = "队列只记台账，重跑在模块页发起：打开该作品，勾上这段再出片。";
      r.addEventListener("click", () => toast("到" + ((JOBS.MODULES[j.module] || {}).label || j.module) + "页打开该作品，勾上这段点「出这一段」"));
      acts.appendChild(r);
    }
    d.appendChild(acts);
    return d;
  }

  function qRow(j, tick) {
    const row = el("div", "q-row" + (state.qOpen === j.id ? " is-open" : ""));
    const line = el("div", "q-line");
    line.appendChild(statusBadge(j));
    line.appendChild(el("span", "q-mod", j.moduleLabel));
    const obj = el("span", "q-obj");
    obj.appendChild(el("span", "q-work", j.work || "（无名）"));
    if (j.segNo) obj.appendChild(el("span", "q-seg", j.segNo));
    line.appendChild(obj);
    line.appendChild(el("span", "q-stage", stageNote(j, tick)));
    line.appendChild(el("span", "q-dur", durText(j, tick)));
    line.appendChild(el("span", "q-ago", JOBS.ago(j.startedAt)));
    const acts = el("span", "q-row-acts");
    if (j.status === "queued" || j.status === "running") {
      const stop = el("button", "q-btn q-btn-warn", "停止");
      stop.type = "button";
      stop.title = j.live ? "请求 owner 页中断本段生成" : "owner 不在线，直接标记为已停止";
      stop.addEventListener("click", (e) => {
        e.stopPropagation();
        if (j.live) { JOBS.requestStop(j.id); toast("已请求停止，owner 页会中断本段"); }
        else { JOBS.stopped(j.id, "队列页停止（owner 不在线）"); toast("已标记停止"); }
        renderQueue();
      });
      acts.appendChild(stop);
    }
    const del = el("button", "q-btn q-btn-bad", "删除");
    del.type = "button";
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!window.confirm("删除这条任务记录？（只删台账，不动已落盘产物）")) return;
      JOBS.remove(j.id);
      if (state.qOpen === j.id) state.qOpen = "";
      renderQueue();
    });
    acts.appendChild(del);
    acts.appendChild(el("span", "q-caret", state.qOpen === j.id ? "收起 ▲" : "详情 ▼"));
    line.appendChild(acts);
    line.addEventListener("click", () => {
      state.qOpen = state.qOpen === j.id ? "" : j.id;
      renderQueue();
    });
    row.appendChild(line);
    if (state.qOpen === j.id) row.appendChild(qDetail(j));
    return row;
  }

  let qTimer = null;
  function queueView() {
    const inner = el("div", "tasks-inner");
    if (!JOBS) {
      inner.appendChild(el("div", "empty", "任务登记层（task-jobs.js）未加载，请刷新页面重试。"));
      return inner;
    }
    inner.appendChild(el("p", "head-note", "跨模块生成任务台账：记录随浏览器存储保留，刷新不丢。数字人视频页的出片任务已接入，剧情/画布侧接入同一登记层后自动出现在这里。"));
    inner.appendChild(qFiltersBar());
    const jobs = JOBS.list({ module: state.qModule, status: state.qStatus });
    if (!jobs.length) {
      const all = JOBS.list({});
      const e = el("div", "empty");
      if (!all.length) {
        e.appendChild(icon("s-icon-refresh"));
        e.appendChild(el("div", null, "还没有任务。去数字人视频页点「出这一段」或「生成已勾段」，这里就会列出排队/进行中/失败。"));
      } else {
        e.appendChild(el("div", null, "这个筛选下没有任务。"));
      }
      inner.appendChild(e);
    } else {
      const live = jobs.filter((j) => j.status === "queued" || j.status === "running").length;
      const sum = el("div", "q-sum", `共 ${jobs.length} 条` + (live ? ` · 进行中 ${live}` : ""));
      inner.appendChild(sum);
      jobs.forEach((j) => inner.appendChild(qRow(j, Date.now())));
    }
    return inner;
  }

  let qSig = "";
  function renderQueue() {
    if (state.view !== "queue") return;
    // 2s tick 常跑；列表内容没变就不重绘（详情日志滚动位置别被刷掉，耗时走表每秒变会自然触发）
    if (JOBS) {
      const nowMs = Date.now();
      const jobs = JOBS.list({ module: state.qModule, status: state.qStatus });
      const sig = state.qOpen + "|" + state.qModule + "|" + state.qStatus + "|" +
        jobs.map((j) => {
          const end = j.endedAt || nowMs;
          const cf = state.qComfy[j.id];
          return `${j.id}:${j.status}:${j.live ? 1 : 0}:${j.stage}:${cf ? (cf.running ? "r" : cf.ahead) : ""}:${Math.floor((end - j.startedAt) / 1000)}`;
        }).join(",");
      if (sig === qSig && body.firstChild) return;
      qSig = sig;
    }
    body.replaceChildren(queueView());
    if (!JOBS) return;
    // 有 live 任务才刷 ComfyUI 真实排队位（只读 GET，探不到静默）
    const hasLive = JOBS.list({ status: "live" }).length > 0;
    if (hasLive && Date.now() - state.qProbedAt > 5000) {
      state.qProbedAt = Date.now();
      JOBS.probeComfy().then((m) => { state.qComfy = m || {}; qSig = ""; }).catch(() => {});
    }
  }
  function ensureQueueTicker(on) {
    if (on && !qTimer) {
      qTimer = setInterval(renderQueue, 2000);
      window.addEventListener("storage", onJobsStorage);
    } else if (!on && qTimer) {
      clearInterval(qTimer);
      qTimer = null;
      window.removeEventListener("storage", onJobsStorage);
    }
  }
  let qStorageTimer = null;
  function onJobsStorage(e) {
    if (!e.key || !e.key.startsWith("manshiguang:task-jobs")) return;
    clearTimeout(qStorageTimer);
    qStorageTimer = setTimeout(renderQueue, 200); // 合并 motion 侧高频写入，防抖重绘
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
    foldBtn.hidden = state.view === "queue";
    if (state.view === "queue") {
      ensureQueueTicker(true);
      renderQueue();
      return;
    }
    ensureQueueTicker(false);
    body.appendChild(summaryView());
  }

  // ---- 事件 ----
  tabsEl.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-view]");
    if (!btn || btn.dataset.view === state.view) return;
    state.view = btn.dataset.view;
    [...tabsEl.querySelectorAll("button")].forEach((b) => b.classList.toggle("is-active", b === btn));
    render();
  });
  foldBtn.addEventListener("click", () => {
    const withEps = state.projects.filter((p) => !p.noAuth && !p.error && p.episodes.length);
    const allOpen = withEps.length && withEps.every((p) => state.open.has(p.token));
    state.open = allOpen ? new Set() : new Set(withEps.map((p) => p.token));
    render();
  });
  refreshBtn.addEventListener("click", () => {
    if (state.view === "queue") { state.qProbedAt = 0; qSig = ""; renderQueue(); toast("已刷新队列"); return; }
    scan();
    toast("已重新扫描");
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeOverlay(); });

  scan();
})();
