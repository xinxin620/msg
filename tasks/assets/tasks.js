// 任务队列 · 视图层（task-jobs.js 登记层的跨模块真队列：motion/story/canvas/workshop/voice 写入，此处统一停止/重试/清理）。
// 原「任务与成片」汇总视图（项目扫描/产物弹层）已删除——素材浏览由 media/ 独立页承担；本文件只碰 DOM。
(() => {
  "use strict";

  const JOBS = window.__MS_TASK_JOBS__;

  const body = document.getElementById("tasksBody");
  const toastEl = document.getElementById("tasksToast");
  const refreshBtn = document.getElementById("refreshBtn");

  const state = { qModule: "all", qStatus: "all", qOpen: "", qComfy: {}, qProbedAt: 0 };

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

  const Q_FILTERS = [
    { key: "all", label: "全部" },
    { key: "live", label: "进行中" },
    { key: "done", label: "成功" },
    { key: "failed", label: "失败" },
    { key: "stopped", label: "已停止" },
    { key: "logs", label: "日志" },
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
    if (j.kind === "log") return el("span", "q-badge bad", "报错");
    const cls = j.stalled ? "stall" : (j.status === "done" ? "ok" : j.status === "failed" ? "bad" : j.status === "stopped" ? "stop" : "live");
    const text = j.stalled ? "已中断" : j.statusLabel;
    return el("span", "q-badge " + cls, text);
  }
  // 耗时：进行中走表（含排队），已结束定格在 endedAt-startedAt，mm:ss
  function durText(j, tick) {
    if (!JOBS || j.kind === "log") return "";
    const end = j.endedAt || (j.status === "queued" || j.status === "running" ? tick : j.startedAt);
    return JOBS.fmtDur(end - j.startedAt);
  }
  function stageNote(j, tick) {
    if (j.kind === "log") return j.label || "页面操作"; // 日志行阶段位让给操作类型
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
      if (!window.confirm("清除全部已结束（成功/失败/已停止）任务记录？进行中任务与「日志」报错记录不受影响。")) return;
      JOBS.clearFinished();
      toast("已清除已结束任务");
      renderQueue();
    });
    bar.appendChild(clr);
    return bar;
  }

  function qDetail(j) {
    const d = el("div", "q-detail");
    if (j.kind === "log") {
      // 页面级报错行：无阶段轨迹，正文即错误；只给「去模块页」
      d.appendChild(el("div", "q-err", "报错：" + j.error));
      const acts = el("div", "q-acts");
      const page = (JOBS.MODULES[j.module] || {}).page;
      if (page) {
        const a = el("a", "q-btn", "去" + ((JOBS.MODULES[j.module] || {}).label || j.module) + "页");
        a.href = page; a.target = "_blank"; a.rel = "noopener";
        acts.appendChild(a);
      }
      d.appendChild(acts);
      return d;
    }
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
    inner.appendChild(el("p", "head-note", "跨模块生成任务台账：记录随浏览器存储保留，刷新不丢。各模块页面级报错也汇入这里（切「日志」筛选回看）。"));
    inner.appendChild(qFiltersBar());
    const jobs = JOBS.list({ module: state.qModule, status: state.qStatus });
    if (!jobs.length) {
      const all = JOBS.list({});
      const e = el("div", "empty");
      if (!all.length) {
        e.appendChild(icon("s-icon-refresh"));
        e.appendChild(el("div", null, "还没有任务。去数字人视频页点「出这一段」或「生成已勾段」，这里就会列出排队/进行中/失败。"));
      } else {
        e.appendChild(el("div", null, state.qStatus === "logs" ? "还没有页面级报错记录。" : "这个筛选下没有任务。"));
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
  function ensureQueueTicker() {
    if (qTimer) return;
    qTimer = setInterval(renderQueue, 2000);
    window.addEventListener("storage", onJobsStorage);
  }
  let qStorageTimer = null;
  function onJobsStorage(e) {
    if (!e.key || !e.key.startsWith("manshiguang:task-jobs")) return;
    clearTimeout(qStorageTimer);
    qStorageTimer = setTimeout(renderQueue, 200); // 合并 motion 侧高频写入，防抖重绘
  }

  // ---- 事件 ----
  refreshBtn.addEventListener("click", () => {
    state.qProbedAt = 0;
    qSig = "";
    renderQueue();
    toast("已刷新队列");
  });

  ensureQueueTicker();
  renderQueue();
})();
