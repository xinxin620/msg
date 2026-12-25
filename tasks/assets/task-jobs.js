// 跨模块生成任务登记层（纯逻辑，无 DOM）：tasks 页「队列」与 motion 右栏共用的真相源。
//
// 持久化选型：**localStorage 单一真相源**（键见 LS），不落作品目录 jobs.json。理由：
// ① 登记必须覆盖「提交前就失败」的任务（ComfyUI 未就绪/没选工作流/没挂驱动），那一刻根本没有
//    可用的目录句柄，落盘方案对最该看的失败反而什么都记不下；
// ② tasks 页要在**没有任何项目授权**时也能列出历史，FS 读取要 token、异步、可能弹授权框；
// ③ 跨 frame（studio 里的 motion iframe ↔ tasks iframe）同源 localStorage 天然共享，
//    且 `storage` 事件自带跨页推送（停止请求/心跳就是靠这对小键做轮询外的即时通道）。
// 代价：换浏览器/清站点数据会丢队列历史——可接受（产物本身在磁盘，队列只是执行台账）。
//
// 记录：{id, module, work, segNo, label, status, stages[], log[], startedAt, endedAt, error, meta, note}
// status：queued 排队中 | running 进行中 | done 成功 | failed 失败 | stopped 已停止
// stages：[{name, label, at, note}] 阶段轨迹——**阶段化进度**取代按耗时瞎涨的假百分比。
// 心跳与停止请求走独立小键（热数据），别每 2s 重写整个任务数组。
// 「已中断」不落库：running 且 owner 心跳超时，由视图按 stalled 字段判定（诚实口径，不造假状态）。
(() => {
  "use strict";

  const LS = {
    jobs: "manshiguang:task-jobs",       // 冷数据：任务内容
    beats: "manshiguang:task-jobs:beat", // 热数据：{[id]: ts} owner 心跳
    stop: "manshiguang:task-jobs:stop",  // 热数据：{[id]: ts} 用户请求停止
    retry: "manshiguang:task-jobs:retry",// 热数据：{[id]: ts} 队列页请求重试（模块页打开作品时取走）
  };
  const MAX_JOBS = 120;      // 上限：先淘汰最老的已结束任务
  const MAX_LOGS = 60;       // 页面级错误日志行（kind:"log"）独立配额，不与任务行互挤
  const LOG_DEDUPE_MS = 30000; // 同模块同文案 30s 内只留一条，防连点刷屏
  const MAX_LOG = 80;        // 单任务日志条数上限（滚动窗口）
  const STALL_MS = 20000;    // 心跳超过这个数＝owner 没了（刷新/关页/崩溃）

  const MODULES = {
    motion: { label: "数字人视频", page: "../motion/index.html" },
    story: { label: "剧情导演台", page: "../story/index.html" },
    canvas: { label: "画布", page: "../canvas/index.html" },
    gallery: { label: "姿势库", page: "../gallery/index.html" },
    workshop: { label: "图片工坊", page: "../workshop/index.html" },
    voice: { label: "音色库", page: "../voices/index.html" },
  };
  const STATUS_LABEL = { queued: "排队中", running: "进行中", done: "成功", failed: "失败", stopped: "已停止" };
  // ComfyUI 出片的标准阶段（其它模块自报同名即可复用；顺序即步骤条顺序）
  const STAGES = {
    comfy: [
      { name: "read", label: "读工作流" },
      { name: "upload", label: "上传素材" },
      { name: "submit", label: "提交" },
      { name: "queued", label: "排队" },
      { name: "running", label: "生成中" },
      { name: "fetch", label: "取回成片" },
      { name: "save", label: "落盘" },
    ],
    quick: [{ name: "run", label: "执行" }],
  };
  const LABELS = {};
  Object.keys(STAGES).forEach((k) => STAGES[k].forEach((s) => { if (!LABELS[s.name]) LABELS[s.name] = s.label; }));

  const store = () => globalThis.localStorage || null;
  function readJson(key, fallback) {
    const s = store();
    if (!s) return fallback;
    try {
      const v = JSON.parse(s.getItem(key) || "null");
      return v && typeof v === "object" ? v : fallback;
    } catch (_) { return fallback; }
  }
  function writeJson(key, val) {
    const s = store();
    if (!s) return false;
    try { s.setItem(key, JSON.stringify(val)); return true; }
    catch (_) { return false; } // 配额满：登记失败绝不能把生成流程带崩
  }

  const now = () => Date.now();
  const uid = () => `j${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  const str = (v, max) => {
    let t = String(v == null ? "" : v);
    if (t.length > (max || 300)) t = t.slice(0, max || 300) + "…";
    return t;
  };

  function load() {
    const bag = readJson(LS.jobs, { v: 1, jobs: [] });
    return Array.isArray(bag.jobs) ? bag.jobs.filter((j) => j && j.id) : [];
  }
  function save(jobs) {
    writeJson(LS.jobs, { v: 1, jobs });
  }
  // 只留最新 MAX_JOBS 条：已结束先淘汰，全在进行中也硬封顶（留最近开的），防异常堆积。
  // 日志行（kind:"log"）单独走 MAX_LOGS 配额，先摘出来再淘汰任务行。
  function prune(jobs) {
    const byNew = (a, b) => (b.startedAt || 0) - (a.startedAt || 0) || (b.endedAt || 0) - (a.endedAt || 0);
    const logs = jobs.filter((j) => j.kind === "log").sort(byNew).slice(0, MAX_LOGS);
    jobs = jobs.filter((j) => j.kind !== "log");
    if (jobs.length <= MAX_JOBS) return jobs.concat(logs).sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
    const live = jobs.filter((j) => j.status === "queued" || j.status === "running").sort(byNew);
    const dead = jobs.filter((j) => j.status !== "queued" && j.status !== "running").sort(byNew);
    const keepDead = dead.slice(0, Math.max(0, MAX_JOBS - live.length));
    return live.slice(0, MAX_JOBS).concat(keepDead.slice(0, Math.max(0, MAX_JOBS - Math.min(live.length, MAX_JOBS))))
      .concat(logs).sort((a, b) => (a.startedAt || 0) - (b.startedAt || 0));
  }
  function mutate(id, fn) {
    const jobs = load();
    const job = jobs.find((j) => j.id === id);
    if (!job) return null;
    fn(job);
    save(prune(jobs));
    return job;
  }

  /* ===== 写侧 ===== */
  function start(info) {
    const i = info || {};
    const job = {
      id: uid(),
      module: str(i.module || "story", 20),
      work: str(i.work, 120),
      segNo: str(i.segNo, 24),
      label: str(i.label || "生成任务", 80),
      status: i.status === "running" ? "running" : "queued",
      stage: "",
      note: "",
      stages: [],
      log: [],
      startedAt: now(),
      endedAt: 0,
      error: "",
      meta: i.meta && typeof i.meta === "object" ? i.meta : {},
    };
    const jobs = load();
    jobs.push(job);
    save(prune(jobs));
    beat(job.id); // 创建者＝当下活着的 owner，立刻上心跳，免得刚登记的 queued 被误判「已中断」
    return job.id;
  }
  // 页面级错误日志：一条 kind:"log" 的轻量行（不是任务），供队列页「日志」筛选统一回看。
  // 只该在错误级 toast 处调用；同模块同文案 30s 去重，防连点刷屏。
  function logError(module, text, ctx) {
    const c = (ctx && typeof ctx === "object") ? ctx : {};
    const jobs = load();
    const t = str(text, 300);
    const dup = jobs.some((j) => j.kind === "log" && j.module === module && j.error === t && now() - (j.startedAt || 0) < LOG_DEDUPE_MS);
    if (dup) return null;
    const job = {
      id: uid(), kind: "log",
      module: str(module || "story", 20),
      work: str(c.work, 120),
      segNo: "",
      label: str(c.label || "页面操作", 80),
      status: "failed",
      stage: "", note: "",
      stages: [], log: [],
      startedAt: now(), endedAt: 0,
      error: t, meta: {},
    };
    jobs.push(job);
    save(prune(jobs));
    return job.id;
  }
  function log(id, text, cls) {
    mutate(id, (j) => {
      j.log.push({ t: now(), text: str(text, 400), cls: str(cls || "", 10) });
      if (j.log.length > MAX_LOG) j.log.splice(0, j.log.length - MAX_LOG);
    });
  }
  // 阶段推进：同名阶段只更新尾注（排队位置这种会变很多次），换阶段才追加 + 记一条日志
  function stage(id, name, note) {
    const key = str(name || "run", 24);
    return mutate(id, (j) => {
      const label = LABELS[key] || key;
      const last = j.stages[j.stages.length - 1];
      if (last && last.name === key) {
        if (note) { last.note = str(note, 120); j.note = last.note; }
      } else {
        if (last) last.endedAt = now();
        j.stages.push({ name: key, label, at: now() });
        j.log.push({ t: now(), text: label + (note ? "（" + str(note, 120) + "）" : ""), cls: "stage" });
        if (j.log.length > MAX_LOG) j.log.splice(0, j.log.length - MAX_LOG);
      }
      j.stage = label;
      if (j.status === "queued") j.status = "running";
      j.note = note ? str(note, 120) : "";
    });
  }
  function setMeta(id, patch) {
    mutate(id, (j) => { Object.assign(j.meta, (patch && typeof patch === "object") ? patch : {}); });
  }
  // 日志口径：状态跃迁本身不再各推一条——调用方的阶段推进（stage）与结果播报（motion note2→log）
  // 已在场，重复补一行只会刷屏。stopped 例外：队列页/批量收尾直接标停时没有别的写入方，note 即日志。
  function finish(id, meta) {
    const j = mutate(id, (x) => {
      x.status = "done";
      x.endedAt = now();
      if (x.stages.length) x.stages[x.stages.length - 1].endedAt = x.endedAt;
      if (meta && typeof meta === "object") Object.assign(x.meta, meta);
      x.error = "";
    });
    dropBeat(id);
    return j;
  }
  function fail(id, err, meta) {
    const text = (err && err.message) || String(err || "未知错误");
    const j = mutate(id, (x) => {
      x.status = "failed";
      x.endedAt = now();
      if (x.stages.length) x.stages[x.stages.length - 1].endedAt = x.endedAt;
      if (meta && typeof meta === "object") Object.assign(x.meta, meta);
      x.error = str(text, 600);
    });
    dropBeat(id);
    return j;
  }
  function stopped(id, note) {
    const j = mutate(id, (x) => {
      x.status = "stopped";
      x.endedAt = now();
      if (x.stages.length) x.stages[x.stages.length - 1].endedAt = x.endedAt;
      if (note) x.log.push({ t: x.endedAt, text: str(note, 200), cls: "" });
    });
    dropBeat(id);
    return j;
  }

  // 重试复用旧行：清空终态重新开跑（日志留滚动历史，阶段轨迹重记）
  function reopen(id) {
    return mutate(id, (j) => {
      j.status = "queued";
      j.stage = "";
      j.note = "";
      j.stages = [];
      j.error = "";
      j.startedAt = now();
      j.endedAt = 0;
      j.log.push({ t: now(), text: "重试（同一任务重新开跑）", cls: "stage" });
      if (j.log.length > MAX_LOG) j.log.splice(0, j.log.length - MAX_LOG);
    });
  }

  /* ===== 心跳 / 停止（跨 frame 的即时通道） ===== */
  function beat(id) {
    const m = readJson(LS.beats, {});
    m[id] = now();
    writeJson(LS.beats, m);
  }
  function dropBeat(id) {
    const m = readJson(LS.beats, {});
    if (id in m) { delete m[id]; writeJson(LS.beats, m); }
  }
  function beats() { return readJson(LS.beats, {}); }
  function requestStop(id) {
    const m = readJson(LS.stop, {});
    m[id] = now();
    writeJson(LS.stop, m);
  }
  function shouldStop(id) { return !!(readJson(LS.stop, {})[id]); }
  function clearStop(id) {
    const m = readJson(LS.stop, {});
    if (id in m) { delete m[id]; writeJson(LS.stop, m); }
  }
  // 重试：登记一次意图，模块页打开对应作品时取走并消费（勾上该段、提示点「生成已勾段」）
  function requestRetry(id) {
    const m = readJson(LS.retry, {});
    m[id] = now();
    writeJson(LS.retry, m);
  }
  function takeRetries(work) {
    const m = readJson(LS.retry, {});
    const jobs = load();
    const hits = [];
    Object.keys(m).forEach((id) => {
      if (m[id] < now() - 10 * 60 * 1000) { delete m[id]; return; } // 10 分钟过期，别拿陈旧意图误勾
      const job = jobs.find((j) => j.id === id);
      if (!job || (work && job.work !== work)) return;
      hits.push(job);
      delete m[id];
    });
    writeJson(LS.retry, m);
    return hits;
  }

  /* ===== 读侧 ===== */
  function decorate(job, beatMap) {
    const bm = beatMap || beats();
    const out = Object.assign({}, job);
    out.moduleLabel = (MODULES[job.module] || {}).label || job.module;
    out.statusLabel = job.kind === "log" ? "报错" : (STATUS_LABEL[job.status] || job.status);
    out.beatAt = bm[job.id] || 0;
    out.live = !!out.beatAt && now() - out.beatAt < STALL_MS;
    out.stalled = job.kind !== "log" && (job.status === "running" || job.status === "queued") && !out.live;
    out.stopReq = false;
    out.durMs = (job.endedAt || now()) - (job.startedAt || now());
    return out;
  }
  function list(opts) {
    const o = opts || {};
    const bm = beats();
    const sm = readJson(LS.stop, {});
    const jobs = load().map((j) => {
      const d = decorate(j, bm);
      d.stopReq = !!sm[j.id];
      return d;
    });
    let out = jobs;
    if (o.module && o.module !== "all") out = out.filter((j) => j.module === o.module);
    // 日志行（kind:"log"）只在「日志」筛选出现；任务状态筛选与「全部」都不混入
    if (o.status === "logs") out = out.filter((j) => j.kind === "log");
    else if (o.status && o.status !== "all") out = out.filter((j) => j.kind !== "log" && (o.status === "live" ? (j.status === "queued" || j.status === "running") : j.status === o.status));
    else out = out.filter((j) => j.kind !== "log");
    return out.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  }
  function get(id) {
    const job = load().find((j) => j.id === id);
    return job ? decorate(job) : null;
  }
  // 某作品/某段的最新在跑任务（motion 出片前复用批量预登记的那条，避免重复建行）
  function findOpen(module, work, segNo) {
    return list({ module: module, status: "live" }).find((j) => (!work || j.work === work) && (!segNo || j.segNo === segNo)) || null;
  }
  function remove(id) {
    const jobs = load().filter((j) => j.id !== id);
    save(jobs);
    dropBeat(id);
    clearStop(id);
    const rm = readJson(LS.retry, {});
    if (id in rm) { delete rm[id]; writeJson(LS.retry, rm); }
  }
  function clearFinished() {
    // 只清已结束任务；页面级日志行（kind:"log"）保留——「清除已结束」不该顺手抹掉报错中心
    const jobs = load().filter((j) => j.kind === "log" || j.status === "queued" || j.status === "running");
    save(jobs);
    const keep = new Set(jobs.map((j) => j.id));
    const bm = readJson(LS.beats, {});
    Object.keys(bm).forEach((k) => { if (!keep.has(k)) delete bm[k]; });
    writeJson(LS.beats, bm);
    const sm = readJson(LS.stop, {});
    Object.keys(sm).forEach((k) => { if (!keep.has(k)) delete sm[k]; });
    writeJson(LS.stop, sm);
  }

  /* ===== ComfyUI 真实排队信号（读侧尽力而为，纯增强：失败/缺模块一律静默） ===== */
  // prompt_id → 任务 id：提交时登记，供队列页现探该机 /queue 标「排队第 N / 生成中」。
  // 映射单独存一个小键（短 TTL 清理），不塞进 job——job 会被多 frame 整条重写，嵌套字段会丢。
  const CK = "manshiguang:task-jobs:comfy";
  function comfyMap() {
    const bag = readJson(CK, {});
    const cut = now() - 24 * 3600 * 1000;
    const out = {};
    Object.keys(bag).forEach((k) => { if (bag[k] && bag[k].at > cut) out[k] = bag[k]; });
    return out;
  }
  function registerComfy(id, promptId, base) {
    if (!id || !promptId || !base) return;
    const bag = comfyMap();
    bag[String(promptId)] = { id: id, base: base, at: now() };
    writeJson(CK, bag);
  }
  // 返回 Promise<{[jobId]: {ahead, running}}>。tasks 页没载 comfy-pool 时按同源键
  // `manshiguang:canvas-comfyui` 自拼 profile 列表打代理（只读；选机/解析权威仍在 comfy-pool）。
  function comfyProfiles() {
    const POOL = globalThis.__MS_COMFY_POOL__;
    if (POOL && typeof POOL.poolMembers === "function" && typeof POOL.readComfyState === "function") {
      try { return POOL.poolMembers(POOL.readComfyState()); } catch (_) { return []; }
    }
    const cfg = readJson("manshiguang:canvas-comfyui", null);
    const list = (cfg && Array.isArray(cfg.profiles)) ? cfg.profiles : (cfg && cfg.id ? [cfg] : []);
    return list.filter((p) => p && p.baseUrl).map((p) => {
      let base = String(p.baseUrl).replace(/\/+$/, "");
      if (!/^https?:\/\//i.test(base)) base = "http://" + base; // 同 comfy-pool normalizeComfyUrl 口径
      return { id: p.id, name: p.name || base, base, apiKey: p.apiKey || "" };
    });
  }
  async function probeComfy() {
    const map = comfyMap();
    const pids = Object.keys(map);
    const out = {};
    if (!pids.length) return out;
    // 只探映射里出现过的 base（提交时登记的），不遍历全池——省无谓往返
    const bases = new Set(pids.map((pid) => map[pid].base).filter(Boolean));
    const profs = comfyProfiles().filter((p) => bases.has(p.base));
    if (!profs.length) return out;
    await Promise.all(profs.map(async (p) => {
      const headers = { "Cache-Control": "no-store" };
      if (p.apiKey) headers["X-MS-Comfy-Key"] = p.apiKey; // 每 profile 各自一份，防并发串 key
      try {
        const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 4000) : null;
        const resp = await fetch(`/__comfy/queue?base=${encodeURIComponent(p.base)}`, { method: "GET", headers, signal: ctrl && ctrl.signal, mode: "same-origin", cache: "no-store" });
        if (timer) clearTimeout(timer);
        if (!resp.ok) return;
        const payload = JSON.parse(await resp.text());
        // ComfyUI /queue 元组 [number, prompt_id, workflow, extra, outputs]——prompt_id 在第 1 位
        const running = Array.isArray(payload && payload.queue_running) ? payload.queue_running : [];
        const pend = Array.isArray(payload && payload.queue_pending) ? payload.queue_pending : [];
        pend.forEach((t, i) => {
          const hit = map[String(t && t[1])];
          if (hit && !out[hit.id]) out[hit.id] = { ahead: i + 1, running: false };
        });
        running.forEach((t) => {
          const hit = map[String(t && t[1])];
          if (hit) out[hit.id] = { ahead: 0, running: true };
        });
      } catch (_) { /* 探不到＝不显示排队信息，绝不拦队列页 */ }
    }));
    return out;
  }

  /* ===== 格式化（视图与 motion 共用，纯函数） ===== */
  const pad2 = (n) => String(n).padStart(2, "0");
  // 耗时 mm:ss（超 1 小时带小时位），任务列表与段卡都用它
  function fmtDur(ms) {
    const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return h ? `${h}:${pad2(m)}:${pad2(sec)}` : `${m}:${pad2(sec)}`;
  }
  function fmtClock(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }
  function ago(ts) {
    if (!ts) return "";
    const s = Math.floor((now() - ts) / 1000);
    if (s < 10) return "刚刚";
    if (s < 60) return s + " 秒前";
    if (s < 3600) return Math.floor(s / 60) + " 分钟前";
    if (s < 86400) return Math.floor(s / 3600) + " 小时前";
    return Math.floor(s / 86400) + " 天前";
  }

  const api = {
    LS, MAX_JOBS, MAX_LOGS, MAX_LOG, STALL_MS, MODULES, STATUS_LABEL, STAGES,
    start, stage, log, logError, beat, setMeta, finish, fail, stopped, reopen,
    requestStop, shouldStop, clearStop, dropBeat, beats,
    requestRetry, takeRetries,
    list, get, findOpen, remove, clearFinished, prune,
    registerComfy, probeComfy,
    fmtDur, fmtClock, ago,
  };
  if (typeof window !== "undefined") window.__MS_TASK_JOBS__ = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
