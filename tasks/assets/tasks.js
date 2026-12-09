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

  function epRow(ep) {
    const row = el("div", "ep-row");
    row.appendChild(el("span", "ep-name", ep.name));
    DATA.judgeEpisode(ep).columns.forEach((c) => row.appendChild(colNode(c, false)));
    return row;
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
      p.episodes.forEach((ep) => pad.appendChild(epRow(ep)));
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
    inner.appendChild(el("p", "head-note", "按项目汇总每集 剧本 / 分镜 / 资产图 / 成片 的产出进度。点项目展开看每集。"));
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

  scan();
})();
