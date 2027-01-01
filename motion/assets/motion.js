// 数字人视频（motion）· 视图层。
// 只碰 DOM：切段算法在 motion-map.js，落盘/版本/扫描在 motion-data.js（均可 node 测），
// Web Audio 胶水在 motion-audio.js。文件层直接用 story-fs（与剧情导演台共用项目注册表：
// 同一目录授权、同一 token 池，「数字人/」落在 story 项目根下与 剧集/ 平级）；
// 生成复用 story-img/story-video（ComfyUI 后端）。
// 对口型的原音频注入必须在提交前自跑「工作流有没有音频槽」预检——story 侧缺槽只 warn，
// 对口型缺槽＝嘴不对还照样出片，那是假成功，motion 直接拦死。
(() => {
  "use strict";

  const MAP = window.__MS_MOTION_MAP__;
  const DATA = window.__MS_MOTION_DATA__;
  const AUD = window.__MS_MOTION_AUDIO__;
  const RENDER = window.__MS_STORY_RENDER__;
  const FS = window.__MS_STORY_FS__;
  const IMG = window.__MS_STORY_IMG__;
  const VID = window.__MS_STORY_VIDEO__;
  const GEN = window.__MS_STORY_GEN__;
  const JOBS = window.__MS_TASK_JOBS__; // 共享任务登记层（tasks/assets/task-jobs.js）：跨刷新/跨页的任务台账

  const body = document.getElementById("motionBody");
  const toastEl = document.getElementById("motionToast");
  const tabsEl = document.getElementById("tabs");
  const refreshBtn = document.getElementById("refreshBtn");
  const apiChip = document.getElementById("apiChip");
  const apiLabel = document.getElementById("apiLabel");
  const tabWork = document.getElementById("tabWork");
  const wfModal = document.getElementById("wfModal");
  const wfBody = document.getElementById("wfBody");

  const LS = {
    wf: "manshiguang:motion:wf",
    off: "manshiguang:motion:offgroups",
    params: "manshiguang:motion:wfparams",
    pins: "manshiguang:motion:wf-pins", // 常用参数置顶（工坊 workshop:wf-pins 同口径，按工作流全局共享）
    auth: "manshiguang:motion:auth",    // 「以传入素材为准」开关（story comfy-authoritative 同口径）
    skeleton: "manshiguang:motion:skeleton",
    project: "manshiguang:motion:project",
    proj: "manshiguang:motion:proj", // 当前数字人项目层（新模型；webdir 旧卡无此层）
    grid: "manshiguang:motion:grid", // 项目网格尺寸档（导演台同款三档）
    recent: "manshiguang:motion:recent", // 项目最近碰过时间戳 {项目名:ts}（进项目/开作品/保存/钉版都记；FSA 读不到文件夹 mtime，靠它排「最近编辑在前」）
    bgtier: "manshiguang:motion:bgtier", // 动作迁移背景档（B00/B20/B50/B70/B100，默认 B50）
    takeover: "manshiguang:motion:comfy-takeover", // 「存后删」全局默认（新段缺省；同 02/03 全局键）
    segTakeover: "manshiguang:motion:seg-takeover", // 逐段「存后删」覆写 { [segId]: 0|1 }，缺省跟全局默认
    backend: "manshiguang:motion:backend", // 出片后端 comfy|api（仅对口型；动作迁移恒 comfy，同 story video-backend 口径）
    api: "manshiguang:motion:api",         // 视频 API 中转+模型 {transitId,model}
    apiParams: "manshiguang:motion:api-params", // 视频 API 固定档 {ratio,resolution,duration}
  };

  // 动作迁移 `<Subject 2>` 背景五档（口径以 liang-skills mode-motion-transfer.md 为准：
  // 档号＝改动量，相似度＝100−档号；B00 正文禁写百分比，B20 起自报）。整段注入骨架模板的 {{BG_TIER}}。
  const BG_TIERS = {
    B00: {
      label: "B00 · 逐帧照抄（≈100%，正文不写百分比）",
      text: "<Subject 2>：背景环境。直接沿用 <Video 1> 的全部场景空间、环境光、环境色调与景深氛围："
        + "【只报名词＋方位，逐项点到位——如左后方深色高柜与开放柜格、右后方落地窗帘与窗帘上方的暖光、画面下部的浅色亮面地面】，"
        + "逐项逐帧等于 <Video 1>，只继承背景与光照，不继承 <Video 1> 中的角色主体；"
        + "原片人物的【服装逐件点名】一律不得出现在成片中；禁止更换场景类型、增删陈设、改变机位透视与人物在画面中的位置与占比；"
        + "画面裁切线逐帧等于 <Video 1>，禁止自行推近拉远。",
    },
    B20: {
      label: "B20 · 表面重绘（相似度约 80%）",
      text: "<Subject 2>：背景环境。沿用 <Video 1> 的【空间类型】全部空间结构与陈设："
        + "【左右布局与纵深、陈设逐件点名（位置与体量不变）】、机位高度与透视、主光方向与光比、浅景深、人物站位与画面占比；"
        + "成片背景与原片相似度约 80%。允许表面材质与色调被重新渲染：整体色温【旧→新】、【柜体/隔断】材质色【旧→新】、"
        + "【窗帘/背景墙】【旧→新】、地面【旧→新】；陈设的位置、数量与体量一律不变。"
        + "禁止更换场景类型、增删或移动陈设、改变机位与人物占比、把室内简化成样板间；禁止形成第二个人形与侧脸轮廓。"
        + "只继承空间与陈设布局，表面按上述重绘；原片人物的【服装逐件点名】一律不得出现在成片中。",
    },
    B50: {
      label: "B50 · 改一半（相似度约 50%）",
      text: "<Subject 2>：背景环境。保留 <Video 1> 的空间骨架与陈设位置：同一【空间类型】、同一【左右布局与纵深】、"
        + "同一【陈设逐件点名】的位置与体量、同一机位高度与透视、同一【主光方向与光比】、同一浅景深、同一人物站位与画面占比；"
        + "成片背景与原片相似度约 50%。逐项改动：整体色温由原片【旧色调】改为【新色调】（光的位置、方向、软硬与光比不变）；"
        + "【柜体/隔断】由【旧材质旧色】改为【新材质新色】；【窗帘/背景墙】由【旧】改为【新】；地面由【旧地面】改为【新地面】；"
        + "原片【陈设逐件点名】保留位置与体量，外观改为【新外观】。禁止更换场景类型、改变陈设的位置与范围、"
        + "改变机位与人物占比、把室内简化成样板间；禁止镜面、玻璃、大窗与户外纵深；禁止形成第二个人形与侧脸轮廓。"
        + "只继承空间骨架与光位，不继承原片的表面材质与色调；原片人物的【服装逐件点名】一律不得出现在成片中。",
    },
    B70: {
      label: "B70 · 大改（相似度约 30%）",
      text: "<Subject 2>：背景环境。仅从 <Video 1> 继承空间骨架四项：【空间性质】、【左右布局与纵深关系】、"
        + "机位高度与镜头透视、主光方向与光比；其余背景内容一律整片重画，成片背景与原片相似度约 30%。"
        + "逐项改动：整体色温由原片【旧色调】改为明显不同色相的【新色调】（光的位置、方向、软硬与光比不变）；"
        + "【柜体/隔断】由【旧材质旧色】改为【新材质新色】；【窗帘/隔断构件】由【旧】改为【新】；背景墙由【旧】改为【新】；"
        + "地面由【旧地面】改为【新地面】；原片【陈设逐件点名】全部清零，按原位置改为体量相近的【新点缀物件】。"
        + "禁止改变机位、透视、人物在画面中的位置与占比；禁止为交代新空间而拉远镜头；禁止镜面、玻璃大窗与户外纵深；"
        + "禁止形成第二个人形与侧脸轮廓。只继承空间骨架与光位，不继承原片的表面材质、陈设与色调；"
        + "原片人物的【服装逐件点名】一律不得出现在成片中。",
    },
    B100: {
      label: "B100 · 全新场景（相似度约 0%）",
      text: "<Subject 2>：背景环境。全新场景，替换 <Video 1> 的全部空间内容，成片背景与原片相似度约 0%："
        + "【新场景逐项描述——空间类型、地面材质、边界构件、光源方向与色温、少量点缀陈设；明度按服装定：贴身浅色靠暗衬底读轮廓，大体积深色须中明度衬底】。"
        + "只从 <Video 1> 继承以下五项，其余场景内容一律不得出现：机位高度、镜头透视与焦段感、人物在画面中的位置与占比、"
        + "主光方向与光比、景深与背景虚化程度。禁止改变机位、透视、人物占比；禁止为交代新空间而拉远镜头；"
        + "禁止镜面、玻璃、大窗与户外纵深；禁止把原片【逐项列出原片构件】带入；"
        + "原片人物的【服装逐件点名】一律不得出现在成片中。",
    },
  };
  const BG_TIER_DEFAULT = "B50";

  // 数字人一级根 token（空相对路径＝根句柄本身）；作品前缀＝state.mdir（容器即根塌陷时＝空，
  // 旧 webdir 卡恒 数字人/），listWorks/workRel 统一走它。
  const ROOT_TOKEN = "mroot:";

  // 工作台 chip 换了资产根目录：重读根状态并重刷作品列表（frame 只隐藏不销毁）。
  window.addEventListener("message", (event) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || data.source !== "manshiguang-studio" || data.type !== "directory-changed") return;
    loadProjects().then(refreshWorks).catch(() => {});
  });

  const state = {
    view: "projects",       // projects 项目层 | works 作品层 | work 作品详情
    projects: [],           // story-fs 注册表 [{token, name}]（存储目录卡，非 motion 项目层）
    token: "",              // 当前存储 token（空＝没选；ROOT_TOKEN＝数字人一级根）
    hasRoot: false,         // 一级根是否已授权（loadProjects 缓存）
    mdir: "数字人",          // 作品路径前缀（refreshWorks 缓存；塌陷＝""，webdir 恒 数字人）
    flat: false,            // 单层模型（webdir 旧卡：前缀下直接是作品，无项目层）
    proj: "",               // 当前项目层名（""＝未归类＝前缀根下散作品；仅 mroot: 有意义）
    layout: { projects: [], loose: [] }, // 项目层扫描缓存 {projects:[{name,works}],loose:[作品名]}
    works: [],              // [{name, meta, segCount, counts, error}]
    branchFilter: "",       // 作品列表分支筛选（""＝全部；值＝作品.md 的「分支」中文值）
    listError: "",
    noAuth: false,          // listWorks 判定授权未批（不弹框，按钮点了才弹）
    loading: false,
    cur: null,              // {name, meta, segs, stats, adopted, videos, ...}
    dirty: false,
    buffer: null,           // AudioBuffer（整轨解码一次，按段懒切）
    wave: null,
    waveBusy: false,
    audioUrl: "",           // 整轨 objectURL（给 <audio> 播放器试听，切段/切片仍走 buffer）
    audioName: "",          // audioUrl 对应哪个文件名，换轨才重建
    audioPos: 0,            // 播放器上次位置（重渲染不弹回 0）
    trimAudition: false,    // 正在「试听截取片段」→ 到止点自动停
    trim: { a: 0, b: null }, // 主音频截取区间（绝对秒，b null＝整轨尾）。段地图活在截取后时间线上
    subs: [],
    subName: "",
    T: null,                // 工作时长（截取后＝b-a，秒，一位小数）
    focus: "",              // 右栏预览聚焦的段 ID
    notes: [],
    refs: [],               // [{name, path}] refs/ 现扫的图池（共用存放目录；喂不喂由每段 seg.refs 决定）
    pick: new Set(),
    busy: new Set(),
    notes2: {},             // 段 ID -> {cls, text}
    jobIds: {},             // 段 ID -> 登记层任务 ID（跨刷新真相源在 task-jobs.js）
    abort: null,            // 批量共享 AbortController
    open: new Set(),        // 展开的段卡
    fold: new Set(),        // 切段表收起的组 gid（""＝未归组块；仅显示态，不动数据）
    clips: {},              // 段 ID -> {file, url}
    driveClips: {},         // 段 ID -> 驱动视频预览 objectURL（与成片分开缓存）
    refThumbs: {},          // 参考图名 -> 缩略图 objectURL（仅成功才占位；失败不缓存，防破图永久化）
    refTried: {},           // 参考图名 -> 已试读次数（上限 3，防坏文件死循环重试）
    refBad: {},             // 参考图名 -> 读不出原因（空文件/损坏）；显示占位而非破图 alt
    refPick: new Set(),     // 展开「从图池挑图」的段 ID（图池＝refs/ 共用存放处，默认收起）
    apiPick: new Set(),     // 展开「从组池挑出词附图」的段 ID（附图来源＝组池 ∪ apirefs/）
    apiRefsList: [],        // 本作品 apirefs/ 目录下的图（骨架出词单独导入，不进组池/refs）
    wf: "",
    wfSel: "",              // 选择器 token：`tpl:<id>@<n>`＝虚拟模板，裸 path＝原始工作流（LS.wf 存它）
    wfTpl: null,            // 模板命中态 { tpl, modeIdx, mode, path }（原始工作流＝null）
    wfTpls: [],             // data/wf-templates.json 缓存
    tplsLoaded: false,      // 载成才允许判 tpl: token「失效」（拉取失败/未载完时保留选择，防刷新丢）
    wfMissing: [],          // 白名单声明了但字段列表没有的项（工作流改了/组被关）
    wfList: [],
    offGroups: [],
    groups: [],
    wfSeed: [],             // 当前工作流文件自带旁路态（弹层「重置」回到它）
    wfEdits: {},
    wfFields: [],
    wfErr: "",
    auth: true,             // authoritative：以连线为准清烧死模板（story 同款，默认开）
    backend: "comfy",       // 出片后端 comfy|api（仅对口型可切；动作迁移恒 comfy）
    apiTransit: "",         // 视频 API 中转 id
    apiModel: "",           // 视频 API 模型
    apiRatio: "",           // 比例覆写（""＝16:9；对齐作品画幅见 applyApiRatioFromMeta）
    apiResolution: "720P",  // 分辨率档（480P/720P/1080P/4K）
    apiDuration: "",        // 时长档（""＝跟本段秒数；固定值原样喂接口）
    skeletonId: "",
    bgTier: BG_TIER_DEFAULT,  // 动作迁移背景档（骨架 {{BG_TIER}} 注入用）
    gridSize: "standard",   // 项目网格档（导演台同款：compact|standard|large）
  };

  const GRID_SIZES = [
    { id: "compact", label: "紧凑", title: "6 列小卡" },
    { id: "standard", label: "标准", title: "5 列中卡" },
    { id: "large", label: "放大", title: "4 列大卡" },
  ];
  try {
    const g = localStorage.getItem(LS.grid);
    if (g && GRID_SIZES.some((s) => s.id === g)) state.gridSize = g;
  } catch (_) { /* 隐私模式读不到用默认 */ }
  try { const a = localStorage.getItem(LS.auth); if (a != null) state.auth = a !== "0"; } catch (_) {}
  // 出片后端 + 视频 API 参数（全局记忆，同 story video-backend/api/params；动作迁移在渲染/出片处强制 comfy）
  try { const b = localStorage.getItem(LS.backend); if (b === "comfy" || b === "api") state.backend = b; } catch (_) {}
  try { const o = JSON.parse(localStorage.getItem(LS.api) || "{}"); state.apiTransit = String(o.transitId || ""); state.apiModel = String(o.model || ""); } catch (_) {}
  try {
    const p = JSON.parse(localStorage.getItem(LS.apiParams) || "{}");
    state.apiRatio = String(p.ratio || "");
    if (["480P", "720P", "1080P", "4K"].includes(p.resolution)) state.apiResolution = p.resolution;
    state.apiDuration = String(p.duration || "");
  } catch (_) {}
  const persistApi = () => { try { localStorage.setItem(LS.api, JSON.stringify({ transitId: state.apiTransit, model: state.apiModel })); } catch (_) {} };
  const persistApiParams = () => { try { localStorage.setItem(LS.apiParams, JSON.stringify({ ratio: state.apiRatio, resolution: state.apiResolution, duration: state.apiDuration })); } catch (_) {} };
  const persistBackend = () => { try { localStorage.setItem(LS.backend, state.backend); } catch (_) {} };
  // 「存后删除原文件」逐段覆写（同 02/03 卡）：{ [segId]: 0|1 }，缺省＝全局默认（开）。清理失败静默，宁留双份不误伤。
  let motionTakeoverDefault = true;
  try { motionTakeoverDefault = localStorage.getItem(LS.takeover) !== "0"; } catch (_) {}
  let segTakeover = {};
  try { segTakeover = JSON.parse(localStorage.getItem(LS.segTakeover) || "{}") || {}; } catch (_) { segTakeover = {}; }
  const takeoverOnForSeg = (id) => segTakeover[id] ?? motionTakeoverDefault;
  const persistSegTakeover = () => { try { localStorage.setItem(LS.segTakeover, JSON.stringify(segTakeover)); } catch (_) {} };

  let toastTimer = null;
  function toast(msg, bad) {
    toastEl.textContent = msg;
    toastEl.className = "motion-toast" + (bad ? " bad" : "");
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3400);
    if (bad && JOBS && JOBS.logError) { try { JOBS.logError("motion", msg, { work: (state.cur && state.cur.name) || "" }); } catch (_) {} }
  }
  function errText(e) { return (e && e.message) || String(e); }
  // 保序分片并发：同时最多 limit 个 worker，结果按入参顺序返回（等价 Promise.all + 限流）。
  // 项目最近编辑记录（localStorage；散作品记在「未归类」名下）
  function readRecent() { try { return JSON.parse(localStorage.getItem(LS.recent) || "{}") || {}; } catch (_) { return {}; } }
  function touchRecent(proj) {
    const m = readRecent();
    m[proj || DATA.UNGROUPED] = Date.now();
    try { localStorage.setItem(LS.recent, JSON.stringify(m)); } catch (_) {}
  }

  async function mapPool(list, fn, limit = 6) {
    const out = new Array(list.length);
    let i = 0;
    await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, list.length)) }, async () => {
      while (i < list.length) { const k = i++; out[k] = await fn(list[k], k); }
    }));
    return out;
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function icon(id) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#" + id);
    svg.appendChild(use);
    return svg;
  }
  // 分区开口：细线 + 序号 + 标题（+ 尾注）。纯说明不再套盒子——盒子只留给可操作对象。
  function sec(num, title, note) {
    const s = el("div", "sec");
    if (num) s.appendChild(el("span", "sec-num", num));
    s.appendChild(el("span", "sec-title", title));
    if (note) s.appendChild(el("span", "sec-note", note));
    return s;
  }
  function btn(cls, label, fn, title) {
    const b = el("button", cls, label);
    b.type = "button";
    if (title) b.title = title;
    if (fn) b.addEventListener("click", fn);
    return b;
  }
  // 预览播放器：控制条自绘——原生播放键在窄播放器（竖屏驱动 ≈150px）会被折进「⋮」，不可依赖
  function videoBox(cls, muted) {
    const box = el("div", "vbox");
    const vd = document.createElement("video");
    vd.muted = !!muted;
    vd.controls = false;
    vd.preload = "metadata";
    if (cls) vd.className = cls;
    const bar = el("div", "vbar");
    const pb = el("button", "vbtn");
    pb.type = "button";
    pb.appendChild(el("span", "vico"));
    const rng = document.createElement("input");
    rng.type = "range";
    rng.className = "vrng";
    rng.min = "0"; rng.max = "1000"; rng.step = "1"; rng.value = "0";
    rng.setAttribute("aria-label", "播放进度");
    const tm = el("span", "vtime");
    const mb = el("button", "vbtn vmute");
    mb.type = "button";
    const fb = el("button", "vbtn");
    fb.type = "button";
    fb.appendChild(icon("s-icon-full"));
    fb.title = "全屏";
    const fmtT = (s) => {
      const t = Number.isFinite(s) ? s : 0;
      return Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");
    };
    const paint = () => {
      const d = vd.duration || 0;
      const p = d ? Math.min(1, (vd.currentTime || 0) / d) : 0;
      if (!drag) rng.value = String(Math.round(p * 1000));
      rng.style.setProperty("--p", (p * 100).toFixed(2) + "%");
      tm.textContent = fmtT(vd.currentTime) + (d ? " / " + fmtT(d) : "");
    };
    const paintMute = () => {
      mb.textContent = "";
      mb.appendChild(icon(vd.muted ? "s-icon-mute" : "s-icon-sound"));
      mb.title = vd.muted ? "取消静音" : "静音";
    };
    const sync = () => {
      const t = vd.paused ? "播放" : "暂停";
      box.classList.toggle("playing", !vd.paused);
      pb.title = t;
      pb.setAttribute("aria-label", t);
    };
    let drag = false;
    // 条子按画面实际宽度收放：竖屏驱动 ~110px 时先藏读数、再藏静音，免得溢出卡片
    const fit = () => {
      const w = vd.getBoundingClientRect().width;
      box.classList.toggle("narrow", w < 240);
      box.classList.toggle("tiny", w < 150);
    };
    if (window.ResizeObserver) new ResizeObserver(fit).observe(vd);
    vd.addEventListener("loadedmetadata", fit);
    const toggle = () => (vd.paused ? vd.play() : vd.pause());
    pb.addEventListener("click", toggle);
    vd.addEventListener("click", toggle);
    mb.addEventListener("click", () => { vd.muted = !vd.muted; paintMute(); });
    fb.addEventListener("click", () => {
      if (document.fullscreenElement === box) document.exitFullscreen();
      else if (box.requestFullscreen) box.requestFullscreen().catch((e) => toast(errText(e), true));
    });
    rng.addEventListener("pointerdown", () => { drag = true; });
    rng.addEventListener("change", () => { drag = false; });
    rng.addEventListener("input", () => {
      const d = vd.duration || 0;
      if (d) { vd.currentTime = (Number(rng.value) / 1000) * d; rng.style.setProperty("--p", (rng.value / 10) + "%"); }
    });
    for (const ev of ["play", "pause", "ended"]) vd.addEventListener(ev, sync);
    for (const ev of ["loadedmetadata", "durationchange", "timeupdate", "seeked"]) vd.addEventListener(ev, paint);
    box.appendChild(vd);
    bar.appendChild(pb); bar.appendChild(rng); bar.appendChild(tm); bar.appendChild(mb); bar.appendChild(fb);
    box.appendChild(bar);
    sync(); paint(); paintMute(); fit();
    return { box, vd };
  }
  function filePick(label, accept, onFile, multi) {
    const wrap = el("label", "btn-ghost btn-mini file-pick");
    wrap.appendChild(el("span", null, label));
    const input = document.createElement("input");
    input.type = "file";
    if (accept) input.accept = accept;
    if (multi) input.multiple = true;
    input.addEventListener("change", () => {
      const files = Array.from(input.files || []);
      if (files.length) Promise.resolve(onFile(multi ? files : files[0])).catch((e) => toast(errText(e), true));
      input.value = "";
    });
    wrap.appendChild(input);
    return wrap;
  }
  function safeName(name) {
    return String(name || "").replace(/[\\/:*?"<>|]/g, "_").trim().slice(0, 60);
  }
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_) {
      const ta = el("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
      ta.remove();
      return ok;
    }
  }
  const BRANCH_CN = { mv: "MV", presenter: "讲解", standup: "脱口秀", transfer: "动作迁移" };
  const NO_BRANCH = "（未选）"; // 作品列表筛选：还没配分支的作品
  function branchNameCn(id) { return BRANCH_CN[id] || "MV"; }
  function branchIdFromCn(cn) { return { MV: "mv", 讲解: "presenter", 脱口秀: "standup", 动作迁移: "transfer" }[String(cn || "").trim()] || "mv"; }
  // 动作迁移分支：没有音轨就没有气口可切、没有音频切片可喂，切段按秒、出片喂驱动视频。
  function isTransfer() { return !!(state.cur && state.cur.meta["分支"] === "动作迁移"); }
  function segOpts() { return { needsDrive: isTransfer() }; }
  // 骨架模板里的 {{BG_TIER}} ＝ 背景档的 <Subject 2> 整段（无占位符＝原样返回）。
  // tier 传段级覆写；空/失效＝回落顶栏全局档。
  function injectBgTier(text, tier) {
    const t = BG_TIERS[tier] || BG_TIERS[state.bgTier] || BG_TIERS[BG_TIER_DEFAULT];
    return String(text || "").replace(/\{\{BG_TIER\}\}/g, t.text);
  }
  // 本段出词骨架：段没单独选（seg.skeleton 空）＝回落顶栏全局骨架；选了已失效的 id 也回落。
  function skelTplFor(seg) {
    if (!GEN) return null;
    const own = String((seg && seg.skeleton) || "");
    if (own === "__none") return null; // 段显式「不用骨架」，压过全局
    return (own && GEN.templateById(own))
      || (state.skeletonId ? GEN.templateById(state.skeletonId) : null) || null;
  }
  // 本段背景档：段选了合法档＝覆写，空/失效＝回落顶栏全局（injectBgTier 内做回落）。
  function bgTierFor(seg) { return (seg && BG_TIERS[seg.bgTier]) ? seg.bgTier : ""; }
  // 骨架下拉选项集：内置按分支放行（剧本/图片骨架在这没意义）+ 自定义（同 story H3_TPL_IDS 口径）。
  // 对口型拆三张（mv/讲解/脱口秀各带本分支完整语法），全部放行让用户自选——素材包「分支」与本骨架不符时模板内已声明以骨架分支为准。
  function skelTemplates() {
    const allow = new Set(isTransfer()
      ? ["builtin-motion-transfer"]
      : ["builtin-lipsync-mv", "builtin-lipsync-presenter", "builtin-lipsync-standup"]);
    return (GEN ? GEN.templates() : []).filter((x) => !x.builtin || allow.has(x.id));
  }
  // 内置骨架下拉带场景关键词（口播/固定机位等 skill 分支别名）：取 scene「·」后首词（去括号、截到首个「/」）；自定义卡名自明不加
  function skelLabel(t) {
    if (!t.builtin) return t.name;
    const tail = String(t.scene || "").split("·").pop().replace(/（.*$/, "").split("/")[0].trim();
    return t.name + (tail && !t.name.includes(tail) ? `（${tail}）` : "");
  }
  // 出词结果前后带 ```text … ``` 围栏（模型照模板的代码块写）：剥掉最外层围栏，只留正文。
  // 围栏外若还有寒暄句一并丢弃；内含多个围栏（不是单一整块）时原样不动，免得误删。
  function stripOuterFence(text) {
    const t = String(text || "").trim();
    const a = t.indexOf("```");
    if (a < 0) return t;
    const lineEnd = t.indexOf("\n", a);
    if (lineEnd < 0) return t;
    const b = t.lastIndexOf("```");
    if (b <= lineEnd) return t;
    const inner = t.slice(lineEnd + 1, b);
    if (inner.includes("```")) return t;
    return inner.trim() || t;
  }

  // 作品相对路径统一漏斗。motion 域作品＝「项目/作品」两段（未归类 proj=""＝散作品直接落前缀层），
  // webdir 旧卡＝单层作品名（无项目层）。前缀跟 token 域走：mroot: 看塌陷快照，旧卡恒 数字人/。
  // 注意与 DATA.workRel 区分：那边按段列表 join（能吃空段），这边 name 已含项目段、直接拼前缀。
  const workBase = (name) => (state.mdir ? state.mdir + "/" : "") + name;
  const workRel = (name, rel) => `${workBase(name)}/${rel}`;
  // 当前存储上下文的作品名 → 项目路径（"项目/作品"）。flat（webdir）原样返回。
  const projPath = (proj, name) => (state.flat || !proj ? name : `${proj}/${name}`);
  const baseName = (p) => String(p || "").split("/").pop();

  /* ================= 项目（story-fs 注册表共用） ================= */
  async function loadProjects() {
    try {
      state.hasRoot = await FS.hasRoot("motion");
    } catch (_) { state.hasRoot = false; }
    try {
      state.projects = await FS.listProjects();
      // 已授权根＝新模型：只认本域根 token 卡；旧 webdir 项目卡隐藏（磁盘数据不动）。
      if (state.hasRoot) state.projects = state.projects.filter((p) => FS.domainOfToken(p.token) === "motion");
    } catch (e) {
      state.projects = [];
      toast("读项目列表失败：" + errText(e), true);
    }
    try {
      const saved = localStorage.getItem(LS.project) || "";
      if (saved === ROOT_TOKEN && state.hasRoot) state.token = ROOT_TOKEN; // 根模式（新模型：带项目层）
      else if (saved && state.projects.some((p) => p.token === saved)) state.token = saved;
      else if (!state.token) state.token = state.hasRoot ? ROOT_TOKEN : "";
      else if (!state.projects.some((p) => p.token === state.token) && state.hasRoot) state.token = ROOT_TOKEN;
    } catch (_) {}
    // 单层/两层由 token 域决定：mroot:＝项目层新模型；webdir:/root: 旧卡＝单层只读
    state.flat = !!state.token && FS.domainOfToken(state.token) !== "motion";
    if (state.flat) { state.proj = ""; if (state.view === "projects") state.view = "works"; }
    else { try { state.proj = localStorage.getItem(LS.proj) || ""; } catch (_) { state.proj = ""; } }
  }
  // 只查不弹（hasPermission 语义）；重授权走 renderWorks 的按钮——
  // story-fs 的 rootHandle 在真实操作时自己 requestPermission，点击即弹系统框，不必 motion 代劳。

  // token = "webdir:<uuid>:<encodeURIComponent(文件夹名)>"，第三段即授权时抓到的磁盘目录名；
  // "mroot:<相对路径>"（数字人一级根复合格式）取末段。
  function dirNameOf(token) {
    const raw = String(token || "");
    if (raw.startsWith("mroot:")) {
      const segs = raw.slice(6).split("/").filter(Boolean);
      return segs[segs.length - 1] || "";
    }
    const parts = raw.split(":");
    if (parts.length < 3) return "";
    try {
      return decodeURIComponent(parts.slice(2).join(":")) || "";
    } catch (_) {
      return parts.slice(2).join(":");
    }
  }

  function renderProjectBar() {
    const wrap = el("div");
    // 导演台式白底操作条：存储下拉居左、动作按钮居右（两层说明并入下方副标题）
    const panel = el("div", "store-bar");
    // 已授根＝唯一入口在设置→常用，页面不再提供换根按钮；下拉只在有旧项目卡（双轨读旧作品）时出现
    const showSel = !state.hasRoot || state.projects.length > 0;
    if (showSel) {
      const sel = document.createElement("select");
      if (state.hasRoot) {
        const rootOpt = el("option", null, state.mdir ? `根目录\\${state.mdir}（推荐）` : "根目录本身（推荐）");
        rootOpt.value = ROOT_TOKEN;
        if (state.token === ROOT_TOKEN) rootOpt.selected = true;
        sel.appendChild(rootOpt);
      } else {
        const ph = el("option", null, "（选项目）");
        ph.value = "";
        sel.appendChild(ph);
      }
      for (const p of state.projects) {
        const o = el("option", null, state.hasRoot ? `旧存储：${p.name}` : p.name);
        o.value = p.token;
        if (p.token === state.token) o.selected = true;
        sel.appendChild(o);
      }
      // 新模型：根下项目层也进下拉（"存储：根"与"存储：根/项目名"），切项目免回项目列表
      if (state.token === ROOT_TOKEN && !state.flat) {
        const projs = (state.layout.projects || []).map((p) => p.name).sort((a, b) => a.localeCompare(b, "zh-CN"));
        if (projs.length || (state.layout.loose || []).length) {
          const ug = el("option", null, `根\\${DATA.UNGROUPED}（散作品）`);
          ug.value = ROOT_TOKEN + "|";
          if (state.proj === "") ug.selected = true;
          sel.appendChild(ug);
        }
        for (const pn of projs) {
          const o = el("option", null, state.mdir ? `根\\${state.mdir}\\${pn}` : `根\\${pn}`);
          o.value = ROOT_TOKEN + "|" + pn;
          if (state.proj === pn) o.selected = true;
          sel.appendChild(o);
        }
      }
      sel.addEventListener("change", async () => {
        const v = sel.value;
        if (v.startsWith(ROOT_TOKEN + "|")) {
          state.proj = v.slice(ROOT_TOKEN.length + 1);
          try { localStorage.setItem(LS.proj, state.proj); } catch (_) {}
          state.view = "works";
          state.cur = null;
          tabWork.disabled = true;
          tabWork.textContent = "切段与出片";
          syncTabs();
          await refreshWorks();
          return;
        }
        state.token = v;
        state.flat = !!v && FS.domainOfToken(v) !== "motion";
        state.proj = "";
        state.view = state.flat ? "works" : "projects";
        try { localStorage.setItem(LS.project, state.token); localStorage.setItem(LS.proj, ""); } catch (_) {}
        state.cur = null;
        tabWork.disabled = true;
        tabWork.textContent = "切段与出片";
        syncTabs();
        await refreshWorks();
      });
      panel.appendChild(el("span", "sb-label", "存储"));
      panel.appendChild(sel);
    }
    panel.appendChild(el("span", "sb-spacer"));
    // 存储位置回显：卡片名可改，文件夹名才是磁盘真相（浏览器读不到绝对路径）
    if (state.token === ROOT_TOKEN) {
      panel.appendChild(el("span", "sb-hint", state.mdir ? `换根目录请到设置→常用` : "根目录即容器；换根目录请到设置→常用"));
    } else {
      const cur = state.projects.find((p) => p.token === state.token);
      const dir = cur && dirNameOf(cur.token);
      panel.appendChild(el("span", "sb-hint",
        cur ? `旧存储单层：作品落文件夹「${dir || "未知"}」的「数字人/」下` : "先选或添加项目目录"));
    }
    if (!state.hasRoot) {
      panel.appendChild(btn("btn-ghost sb-btn", "授权根目录", async () => {
        try {
          const rec = await FS.pickRootDirectory("motion");
          toast("已授权数字人根目录「" + (rec?.name || "") + "」");
          await loadProjects();
          await refreshWorks();
        } catch (e) { toast(errText(e), true); }
      }));
    }
    // 新建项目唯一入口在操作条右侧（导演台同款）：已授根免弹框，prompt 填名即建夹
    if (state.token === ROOT_TOKEN && !state.flat) {
      panel.appendChild(btn("btn-ghost sb-btn", "＋ 新建项目", async () => {
        const input = window.prompt(`新建项目（建在 ${state.mdir ? "根目录\\" + state.mdir + "\\" : "根目录\\"} 下）：`, "");
        if (input == null) return;
        const name = safeName(input);
        if (!name) { toast("项目名不能为空", true); return; }
        if (name === DATA.UNGROUPED) { toast("「未归类」是保留名（散作品自动归入）", true); return; }
        try {
          const r = await DATA.ensureProject(FS, state.token, name);
          toast(r.created ? `已建项目「${name}」` : `项目「${name}」已存在，直接进去`);
          openProj(name);
        } catch (e) { toast("创建项目失败：" + errText(e), true); }
      }));
    }
    wrap.appendChild(panel);
    return wrap;
  }

  /* ================= 扫描刷新（projects 视图＝扫项目层；works 视图＝扫当前项目作品） ================= */
  async function refreshWorks() {
    try { state.mdir = state.token ? await FS.motionPrefixFor(state.token) : DATA.MOTION_DIR; }
    catch (_) { state.mdir = DATA.MOTION_DIR; }
    state.flat = !!state.token && FS.domainOfToken(state.token) !== "motion";
    if (state.view === "projects" && !state.flat) { await refreshLayout(); return; }
    render();
    if (!state.token) { state.works = []; state.listError = ""; state.noAuth = false; render(); return; }
    state.loading = true;
    render();
    try {
      const r = await DATA.listWorks(FS, state.token, state.proj, state.flat ? { flat: true } : undefined);
      state.listError = r.error || "";
      state.noAuth = !!r.noAuth;
      if (r.noAuth) { state.works = []; state.loading = false; render(); return; }
      // 并发扫各作品（旧 for...await＝N 个作品 N 轮串行往返，作品多时列表迟迟不出）；
      // 限 6 路防几十作品同时打 FSA/IDB 反噬；单个作品扫描抛错只标该卡，不拖垮整表。
      const works = await mapPool(r.works, async (name) => {
        const p = projPath(state.proj, name); // 作品口径＝"项目/作品"（flat/未归类＝裸名）
        let scan;
        try { scan = await DATA.scanWork(FS, RENDER, MAP, state.token, p, { timeoutMs: 8000 }); }
        catch (e) { return { name, meta: {}, segCount: 0, counts: {}, error: errText(e) }; }
        const counts = {};
        for (const seg of scan.segs) {
          const st = DATA.deriveSegState(seg, scan, { needsDrive: scan.meta["分支"] === "动作迁移" });
          counts[st] = (counts[st] || 0) + 1;
        }
        return { name, meta: scan.meta, segCount: scan.segs.length, counts, error: scan.error, editTime: scan.editTime || 0 };
      });
      state.works = works;
    } catch (e) {
      state.works = [];
      state.listError = errText(e);
    } finally {
      state.loading = false;
      render();
    }
  }

  /* ================= 项目层 ================= */
  async function refreshLayout() {
    if (!state.token) { state.layout = { projects: [], loose: [] }; state.listError = ""; state.noAuth = false; render(); return; }
    state.loading = true;
    render();
    try {
      const r = await DATA.scanLayout(FS, state.token);
      state.listError = r.error || "";
      state.noAuth = !!r.noAuth;
      state.layout = { projects: r.projects || [], loose: r.loose || [] };
      // 记住的项目被手删了 → 回项目列表
      if (state.proj && !state.layout.projects.some((p) => p.name === state.proj)) {
        state.proj = "";
        try { localStorage.setItem(LS.proj, ""); } catch (_) {}
      }
    } catch (e) {
      state.layout = { projects: [], loose: [] };
      state.listError = errText(e);
    } finally {
      state.loading = false;
      render();
    }
  }

  function openProj(name) {
    state.proj = name;
    touchRecent(name);
    state.branchFilter = ""; // 换项目：旧筛选对新项目多半无意义
    try { localStorage.setItem(LS.proj, name); } catch (_) {}
    state.view = "works";
    syncTabs();
    refreshWorks().catch((e) => toast(errText(e), true));
  }

  // 项目视图＝导演台同款：头部（标题+说明+网格档位）→ 新建项目行 → 富卡片网格。
  function renderProjects() {
    body.replaceChildren();
    if (!FS) { body.replaceChildren(el("p", "err", "story-fs.js 未加载，刷新页面")); return; }
    body.appendChild(renderProjectBar());
    if (!state.token) {
      const ph = el("div", "placeholder panel");
      ph.appendChild(el("p", "big", "先授权一个数字人根目录"));
      ph.appendChild(el("p", "hint",
        "根目录下按「项目 → 作品」两层管理：先建项目文件夹，再在项目里建作品。"
        + "也可以选旧 story 项目目录（webdir 卡），其下作品维持单层只读。"));
      body.appendChild(ph);
      return;
    }
    if (state.listError) body.appendChild(el("p", "err", "扫描失败：" + state.listError));
    if (state.noAuth) { renderReauth(); return; }

    const loc = state.mdir ? `根目录\\${state.mdir}\\` : "根目录\\";
    const head = el("div", "intro-head");
    const ht = el("div");
    ht.appendChild(el("h2", null, "选择一个项目继续"));
    ht.appendChild(el("p", null, `项目＝${loc.replace(/\\+$/, "")} 下的文件夹，新建后点「刷新」即收录；或点「＋ 新建项目」填名建夹。`));
    head.appendChild(ht);
    const sizeBar = el("div", "grid-size-bar");
    for (const sz of GRID_SIZES) {
      const b = btn("grid-size-btn" + (sz.id === state.gridSize ? " is-active" : ""), sz.label, () => {
        if (sz.id === state.gridSize) return;
        state.gridSize = sz.id;
        try { localStorage.setItem(LS.grid, sz.id); } catch (_) {}
        const keepTop = body.scrollTop;
        renderProjects();
        body.scrollTop = keepTop;
      }, sz.title);
      b.dataset.size = sz.id;
      sizeBar.appendChild(b);
    }
    head.appendChild(sizeBar);
    body.appendChild(head);

    if (state.loading) { renderSpin("扫描项目…"); return; }

    // 最近编辑在前（同导演台 lastOpened 思路）：无记录的新项目沉底按名排
    const recent = readRecent();
    const projs = [...state.layout.projects].sort((a, b) =>
      (recent[b.name] || 0) - (recent[a.name] || 0) || a.name.localeCompare(b.name, "zh-CN"));
    body.appendChild(sec(null, "项目", `${projs.length} 个${state.layout.loose.length ? ` · 未归类 ${state.layout.loose.length} 个散作品` : ""}`));
    const grid = el("div", `project-grid grid-${state.gridSize}`);
    // 未归类＝前缀层根下的散作品（旧两层模型遗留），进项目即可批量收纳
    if (state.layout.loose.length) {
      grid.appendChild(projCard(DATA.UNGROUPED, state.layout.loose.length, null, true));
    }
    for (const p of projs) {
      grid.appendChild(projCard(p.name, (p.works || []).length, loc + p.name, false));
    }
    if (!grid.children.length) {
      const empty = el("div", "pc-empty");
      empty.appendChild(icon("s-icon-folder"));
      const st = el("strong", null, "还没有项目");
      empty.appendChild(st);
      empty.appendChild(el("p", null, "点右上「＋ 新建项目」填名建夹；根下的旧散作品会自动显示在「未归类」。"));
      grid.appendChild(empty);
    }
    body.appendChild(grid);
  }

  // 项目富卡片（导演台 pc-rich 同款三段：头部/徽标+计数/指向路径）
  function projCard(name, count, dirRel, virtual) {
    // 卡内有「删除」按钮 → 容器用 div[role=button]（button 套 button 非法，同 story .project-card）
    const card = el("div", "project-card pc-rich");
    card.setAttribute("role", "button");
    card.tabIndex = 0;
    const top = el("div", "pc-top");
    const ic = el("span", "pc-icon");
    ic.appendChild(icon("s-icon-folder"));
    top.appendChild(ic);
    top.appendChild(el("span", "pc-name", name));
    if (!virtual) {
      const acts = el("span", "pc-actions");
      const ren = btn("pc-act pc-edit", null, async (e) => {
        e.stopPropagation();
        const input = window.prompt(`重命名项目「${name}」＝同时改磁盘文件夹名：`, name);
        if (input == null) return;
        const to = safeName(input);
        if (!to) { toast("新名称不能为空", true); return; }
        if (to === DATA.UNGROUPED) { toast("「未归类」是保留名", true); return; }
        try {
          await FS.moveEntry(state.token, (state.mdir ? state.mdir + "/" : "") + name, to, () => {
            toast("浏览器不支持目录改名，正在复制迁移文件夹（大项目会慢，勿关闭页面）…");
          });
          if (state.proj === name) {
            state.proj = to;
            try { localStorage.setItem(LS.proj, to); } catch (_) {}
          }
          await refreshLayout();
          toast(`已改名「${to}」，磁盘文件夹同步`);
        } catch (err) { toast("重命名失败：" + errText(err), true); }
      }, "改名（含磁盘文件夹）");
      ren.appendChild(icon("s-icon-edit"));
      acts.appendChild(ren);
      const del = btn("pc-act pc-del", null, async (e) => {
        e.stopPropagation();
        const works = (state.layout.projects.find((p) => p.name === name) || {}).works || [];
        if (!window.confirm(works.length
          ? `删除项目「${name}」＝连删 ${works.length} 个作品目录（含音频/成片），不可恢复。`
          : `删除空项目「${name}」？`)) return;
        try {
          await FS.removeTree(state.token, state.mdir ? `${state.mdir}/${name}` : name);
          await refreshLayout();
        } catch (err) { toast("删除项目失败：" + errText(err), true); }
      }, "删除该文件夹（递归）");
      del.appendChild(icon("s-icon-trash"));
      acts.appendChild(del);
      top.appendChild(acts);
    }
    card.appendChild(top);
    if (!virtual) {
      const dir = el("div", "pc-dir");
      dir.appendChild(icon("s-icon-folder"));
      const sp = el("span", null, `指向文件夹 ${dirRel || name}`);
      dir.appendChild(sp);
      dir.title = `磁盘上的文件夹：${dirRel || name}`;
      card.appendChild(dir);
    } else {
      card.appendChild(el("div", "pc-dir", "根下的旧散作品（未分组），进页可批量收纳进项目"));
    }
    const stats = el("div", "pc-stats");
    stats.appendChild(el("span", virtual ? "pc-badge is-warn" : "pc-badge", count ? `${count} ${virtual ? "散作品" : "作品"}` : "空项目"));
    card.appendChild(stats);
    const enter = () => openProj(virtual ? "" : name); // 未归类卡＝proj ""（散作品层）
    card.addEventListener("click", enter);
    card.addEventListener("keydown", (e) => { if (e.target !== card) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); enter(); } });
    return card;
  }

  function renderReauth() {
    const cur = state.projects.find((p) => p.token === state.token);
    body.appendChild(el("p", "warn", `「${cur ? cur.name : state.mdir || "根目录"}」的目录授权没批或已过期。`));
    body.appendChild(btn("btn-ghost btn-mini", "重新授权该目录", async () => {
      try {
        await FS.listDir(state.token, state.mdir || ""); // rootHandle 内部会 requestPermission
        await refreshWorks();
      } catch (e) { toast(errText(e), true); }
    }));
  }

  function renderSpin(txt) {
    const p = el("p", "hint");
    p.appendChild(el("span", "spin"));
    p.appendChild(document.createTextNode(txt));
    body.appendChild(p);
  }

  function renderWorks() {
    body.replaceChildren();
    if (!FS) { body.replaceChildren(el("p", "err", "story-fs.js 未加载，刷新页面")); return; }
    body.appendChild(renderProjectBar());
    if (!state.token) {
      const ph = el("div", "placeholder panel");
      ph.appendChild(el("p", "big", "先选一个项目目录"));
      ph.appendChild(el("p", "hint",
        "数字人作品落在项目目录的「数字人/」子目录下。可以和剧情导演台选同一个目录（剧集/ 与 数字人/ 平级互不干扰），"
        + "目录里放了 story 项目后用上面下拉选它即可。"));
      body.appendChild(ph);
      return;
    }
    if (state.listError) body.appendChild(el("p", "err", "扫描失败：" + state.listError));

    if (state.noAuth) { renderReauth(); return; }

    // 项目层面包屑：返回项目列表 + 当前项目名（webdir 单层模型无此层）
    if (!state.flat) {
      const crumb = el("div", "row proj-crumb");
      crumb.appendChild(btn("btn-ghost btn-mini", "← 项目列表", () => {
        state.view = "projects";
        syncTabs();
        refreshWorks().catch((e) => toast(errText(e), true));
      }));
      crumb.appendChild(el("h2", "proj-title", state.proj || `${DATA.UNGROUPED}（旧散作品）`));
      body.appendChild(crumb);
    }

    const nb = el("div");
    nb.appendChild(sec(null, "新建作品", "作品 = 一条音轨 + 一份切段地图。先建壳，进来后再导音频和字幕。"));
    const panel = el("div", "panel");
    const fields = el("div", "fields");
    const nameInput = document.createElement("input");
    nameInput.placeholder = "作品名（如：夏日 complication）";
    const nf = el("div", "field");
    nf.appendChild(el("label", null, "作品名"));
    nf.appendChild(nameInput);
    fields.appendChild(nf);
    let branch = "mv";
    const chips = el("div", "chips");
    for (const id of Object.keys(BRANCH_CN)) {
      const c = btn("chip" + (id === branch ? " is-on" : ""), BRANCH_CN[id], () => {
        branch = id;
        for (const x of chips.children) x.classList.toggle("is-on", x === c);
      });
      chips.appendChild(c);
    }
    const cf = el("div", "field");
    cf.appendChild(el("label", null, "分支（动作迁移不喂音轨，前三支喂音频切片）"));
    cf.appendChild(chips);
    fields.appendChild(cf);
    panel.appendChild(fields);
    panel.appendChild(btn("btn-primary", "创建作品", async () => {
      const name = safeName(nameInput.value);
      if (!name) { toast("先填作品名", true); return; }
      try {
        const r = await DATA.listWorks(FS, state.token, state.proj, state.flat ? { flat: true } : undefined);
        if (r.works.includes(name)) { toast("已有同名作品，换名字或直接打开它", true); return; }
        const p = projPath(state.proj, name);
        await FS.writeText(state.token, workRel(p, DATA.WORK_FILE), DATA.serializeWorkMeta({ 分支: branchNameCn(branch) }));
        nameInput.value = "";
        await refreshWorks();
        await openWork(p);
      } catch (e) { toast("创建失败：" + errText(e), true); }
    }));
    nb.appendChild(panel);
    body.appendChild(nb);

    // 未归类收纳：把散作品批量搬进正式项目
    if (!state.flat && state.proj === "" && state.layout.loose.length) renderAdoptBar();

    if (state.loading) { renderSpin("扫描作品…"); return; }
    if (!state.works.length) {
      body.appendChild(el("p", "hint", state.flat ? "该存储下还没有作品（旧结构 数字人/ 层）。上面建一个。"
        : state.proj ? `项目「${state.proj}」还没有作品。上面建一个。`
        : "「未归类」里还没有散作品。回项目列表建项目，或把旧作品收纳进来。"));
      return;
    }

    // 分支筛选：默认全部；当前项目没有该分支作品的档位不出现
    const branchKeys = [""];
    for (const cn of Object.values(BRANCH_CN)) if (state.works.some((w) => w.meta["分支"] === cn)) branchKeys.push(cn);
    if (state.works.some((w) => !w.meta["分支"])) branchKeys.push(NO_BRANCH);
    if (!branchKeys.includes(state.branchFilter)) state.branchFilter = ""; // 该档作品已删空→回全部
    // 作品卡同口径：磁盘 mtime（scanWork.editTime）最新在前，无 mtime 回落按名
    const shown = state.works
      .filter((w) => !state.branchFilter || (w.meta["分支"] || NO_BRANCH) === state.branchFilter)
      .slice().sort((a, b) => (b.editTime || 0) - (a.editTime || 0) || a.name.localeCompare(b.name, "zh-CN"));
    const fbar = el("div", "row branch-bar");
    for (const k of branchKeys) {
      const label = k === "" ? "全部" : k === NO_BRANCH ? "未选分支" : k;
      fbar.appendChild(btn("chip" + (state.branchFilter === k ? " is-on" : ""), label, () => {
        if (state.branchFilter === k) return;
        state.branchFilter = k;
        const keepTop = body.scrollTop;
        renderWorks();
        body.scrollTop = keepTop;
      }));
    }
    body.appendChild(fbar);

    if (!shown.length) {
      body.appendChild(el("p", "hint", `没有「${state.branchFilter === NO_BRANCH ? "未选分支" : state.branchFilter}」的作品。`));
      return;
    }
    body.appendChild(sec(null, "作品", `${shown.length} 个`));
    const grid = el("div", "work-grid");
    for (const w of shown) {
      const card = el("button", "work-card");
      card.type = "button";
      card.appendChild(el("div", "w-name", w.name));
      const bits = [];
      if (w.meta["分支"]) bits.push(w.meta["分支"]);
      if (w.meta["总时长"]) bits.push("T " + w.meta["总时长"] + "s");
      if (w.segCount) bits.push(w.segCount + " 段");
      card.appendChild(el("div", "w-meta", bits.join(" · ") || "（还没配元数据）"));
      const bar = el("div", "w-bar");
      for (const st of ["待切", "缺驱动", "缺提示词", "待出片", "待取舍", "已采用"]) {
        if (w.counts[st]) bar.appendChild(el("span", "badge st-" + st, `${st} ${w.counts[st]}`));
      }
      if (!w.segCount) bar.appendChild(el("span", "badge", "未切段"));
      if (w.error) bar.appendChild(el("span", "badge err", w.error));
      card.appendChild(bar);
      const p = projPath(state.proj, w.name);
      card.addEventListener("click", () => openWork(p).catch((e) => toast(errText(e), true)));
      grid.appendChild(card);
    }
    body.appendChild(grid);
  }

  // 「未归类」批量收纳：勾选散作品 → 搬进指定项目（复制后删源）。
  function renderAdoptBar() {
    const wrap = el("div", "panel adopt-panel");
    wrap.appendChild(el("p", "hint", `根下还有 ${state.layout.loose.length} 个旧散作品。勾选后搬进项目，方便管理：`));
    const picked = new Set();
    const list = el("div", "adopt-list");
    for (const n of state.layout.loose) {
      const lb = el("label", "adopt-item");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.addEventListener("change", () => { cb.checked ? picked.add(n) : picked.delete(n); });
      lb.appendChild(cb);
      lb.appendChild(el("span", null, n));
      list.appendChild(lb);
    }
    wrap.appendChild(list);
    const sel = document.createElement("select");
    const ph = el("option", null, "（选目标项目）");
    ph.value = "";
    sel.appendChild(ph);
    for (const p of state.layout.projects) {
      const o = el("option", null, p.name);
      o.value = p.name;
      sel.appendChild(o);
    }
    wrap.appendChild(sel);
    wrap.appendChild(btn("btn-ghost", "搬进项目", async () => {
      if (!picked.size) { toast("先勾选要收纳的作品", true); return; }
      if (!sel.value) { toast("先选目标项目", true); return; }
      try {
        for (const n of Array.from(picked)) await DATA.moveWork(FS, state.token, n, sel.value);
        toast(`已把 ${picked.size} 个作品搬进「${sel.value}」`);
        openProj(sel.value);
      } catch (e) { toast("收纳失败（源目录原样保留，可重试）：" + errText(e), true); }
    }));
    body.appendChild(wrap);
  }

  /* ================= 打开作品 ================= */
  // 旧版切视图前串完 盘扫＋ComfyUI 两个网络请求，用户点了半天没反馈。
  // 现在：点击即刻占位进作品视图（cur.scanning），盘扫与网络在后台回填。
  // openSeq＝重入令牌：连点/切页后旧回填作废，不把上一个作品的结果盖到新作品上。
  async function openWork(name) {
    const seq = (state.openSeq = (state.openSeq || 0) + 1);
    const live = () => seq === state.openSeq;
    touchRecent(state.proj);
    for (const c of Object.values(state.clips)) if (c.url) URL.revokeObjectURL(c.url);
    for (const c of Object.values(state.driveClips)) if (c.url) URL.revokeObjectURL(c.url);
    for (const u of Object.values(state.refThumbs)) if (u) URL.revokeObjectURL(u);
    resetWorkState(name);
    state.cur.scanning = true;
    render();

    let scan;
    try {
      scan = await DATA.scanWork(FS, RENDER, MAP, state.token, name, { timeoutMs: 8000 });
    } catch (e) {
      if (!live()) return;
      state.cur = { name, meta: {}, segs: [], stats: null, adopted: {}, videos: {}, audioFiles: [], driveFiles: [], groups: [], error: errText(e) };
      render();
      toast("读取作品失败：" + errText(e), true);
      return;
    }
    if (!live()) return;
    state.cur = { name, ...scan };
    if (scan.meta["总时长"] && Number(scan.meta["总时长"]) > 0) state.T = MAP.roundSec(Number(scan.meta["总时长"]));
    state.trim = {
      a: scan.meta["截取起"] && Number(scan.meta["截取起"]) > 0 ? MAP.roundSec(Number(scan.meta["截取起"])) : 0,
      b: scan.meta["截取止"] && Number(scan.meta["截取止"]) > 0 ? MAP.roundSec(Number(scan.meta["截取止"])) : null,
    };
    render();

    // ComfyUI 取参挪到视图已出之后：机器没开机/响应慢不再拖住开作品
    if (state.wf) {
      try { state.offGroups = await resolveOffGroups(state.wf); }
      catch (_) { /* 分组读不到：loadWfFields 会记 wfErr 并在出片区标红 */ }
      await loadWfFields({ silent: true });
      if (!live()) return;
      render();
    }

    // 队列页「重试」登记的意图：打开本作品时自动勾上对应段
    consumeRetries();

    state.refThumbs = {};
    state.refTried = {};
    state.refBad = {};
    try {
      const l = await FS.listDir(state.token, workRel(name, DATA.REFS_DIR));
      if (!live()) return;
      state.refs = l.files
        .filter((f) => /\.(png|jpe?g|webp)$/i.test(f.name))
        .map((f) => ({ name: f.name, path: workRel(name, `${DATA.REFS_DIR}/${f.name}`) }));
    } catch (_) { state.refs = []; }
    try {
      const l2 = await FS.listDir(state.token, workRel(name, DATA.APIREFS_DIR));
      if (!live()) return;
      state.apiRefsList = l2.files
        .filter((f) => /\.(png|jpe?g|webp)$/i.test(f.name))
        .map((f) => ({ name: f.name, path: workRel(name, `${DATA.APIREFS_DIR}/${f.name}`) }));
    } catch (_) { state.apiRefsList = []; }
    render(); // 段卡参考图认 state.refs，重扫完补一次渲染

    // 段.md 写了「- 参考图：x.png」但 refs/ 里没这文件＝被手删/改名，标出来别让段假装还带着它
    if (name && scan.segs.some((s) => s.refs && s.refs.length)) {
      const have = new Set(state.refs.map((r) => r.name));
      const lost = scan.segs.filter((s) => (s.refs || []).some((n) => !have.has(n)));
      if (lost.length) toast(`${lost.length} 段的参考图在 refs/ 里找不到：${lost.map((s) => `${s.id}→${(s.refs || []).filter((n) => !have.has(n)).join("、")}`).join("；")}。重新导入并挂上。`, true);
    }

    // 段.md 写了「- 驱动：x.mp4」但 drive/ 里没这文件＝被手删/改名，标出来别让它假装能出片
    if (name && scan.segs.some((s) => s.drive)) {
      const have = new Set(scan.driveFiles || []);
      const lost = scan.segs.filter((s) => s.drive && !have.has(s.drive));
      if (lost.length) toast(`${lost.length} 段的驱动视频在 drive/ 里找不到：${s2ids(lost)}。重新挂一条。`, true);
    }

    if (scan.meta["字幕"] && scan.meta["分支"] !== "动作迁移") {
      try {
        const { text } = await FS.readText(state.token, workRel(name, scan.meta["字幕"]));
        if (!live()) return;
        state.subs = MAP.parseSubtitles(text);
        state.subName = scan.meta["字幕"];
      } catch (_) { toast(`字幕 ${scan.meta["字幕"]} 读不到，重新导入。`, true); }
    }
    if (scan.meta["音频"]) {
      // 后台解码整轨（decodeAudioData 不需要手势）：波形与按段懒切都靠它
      state.waveBusy = true;
      render();
      ensureBuffer().then(() => {
        if (!live()) return;
        if (state.buffer && state.T == null) state.T = MAP.roundSec(state.buffer.duration);
        render();
      }).catch((e) => { if (!live()) return; state.waveBusy = false; toast(errText(e), true); render(); });
    }
    render();
  }

  function s2ids(list) { return list.map((s) => `${s.id}→${s.drive}`).join("、"); }

  // 开作品/切作品时复位本页瞬态（占位与回填共用，字段口径同旧版）
  function resetWorkState(name) {
    state.view = "work";
    state.cur = { name, meta: {}, segs: [], stats: null, adopted: {}, videos: {}, audioFiles: [], driveFiles: [], groups: [], error: "" };
    state.dirty = false;
    state.buffer = null;
    state.wave = null;
    state.waveBusy = false;
    if (state.audioUrl) { URL.revokeObjectURL(state.audioUrl); state.audioUrl = ""; state.audioName = ""; }
    state.subs = [];
    state.subName = "";
    state.T = null;
    state.trim = { a: 0, b: null };
    state.focus = "";
    state.notes = [];
    state.busy = new Set();
    state.notes2 = {};
    state.jobIds = {};
    state.open = new Set();
    state.fold = new Set();
    state.pick = new Set();
    state.clips = {};
    state.driveClips = {};
    state.abort = null;
    tabWork.disabled = false;
    tabWork.textContent = baseName(name);
    syncTabs();
    try { applyWfSel(localStorage.getItem(LS.wf) || ""); } catch (_) {}
  }

  function syncTabs() {
    const pt = tabsEl.querySelector('[data-view="projects"]');
    if (pt) pt.hidden = state.flat; // webdir 旧卡单层：无项目层，隐藏 tab
    for (const b of tabsEl.querySelectorAll("button")) b.classList.toggle("is-active", b.dataset.view === state.view);
  }
  tabsEl.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b || b.disabled) return;
    if (b.dataset.view === "work" && !state.cur) return;
    if (state.view === "work" && state.dirty && !window.confirm("有未保存的改动，离开会丢弃，继续？")) return;
    state.view = b.dataset.view;
    syncTabs();
    if (b.dataset.view === "projects") refreshWorks().catch((e2) => toast(errText(e2), true));
    else render();
  });
  refreshBtn.addEventListener("click", () => {
    if (state.view === "work" && state.cur) {
      if (state.dirty && !window.confirm("有未保存的改动，刷新会丢弃，继续？")) return;
      openWork(state.cur.name).catch((e) => toast(errText(e), true));
    } else {
      loadProjects().then(refreshWorks).catch((e) => toast(errText(e), true));
    }
  });

  function markDirty() { state.dirty = true; }
  // 驱动/本段参考图这类「文件已落盘」的改动：段.md 紧跟写盘，刷新后段记录不丢（其余改动仍走保存按钮）
  async function flushSegs() {
    try { await FS.writeText(state.token, workRel(state.cur.name, DATA.SEG_FILE), DATA.serializeSegFile(currentSegs(), RENDER, isTransfer() ? curGroups() : null)); }
    catch (e) { toast(`段.md 即时写入失败：${errText(e)}`, true); }
  }
  // 文本框防抖落盘：提示词/对照/台词打字即存（800ms），强刷不丢——旧口径「只走保存按钮」被实测背刺过
  let segFlushTimer = null;
  function scheduleFlushSegs() {
    clearTimeout(segFlushTimer);
    segFlushTimer = setTimeout(flushSegs, 800);
  }
  // 场景参考这类 meta 改动：立刻进 作品.md，刷新不丢（saveAll 同函数，幂等）
  async function flushWorkMeta() {
    try { await FS.writeText(state.token, workRel(state.cur.name, DATA.WORK_FILE), DATA.serializeWorkMeta(state.cur.meta)); }
    catch (e) { toast(`作品.md 即时写入失败：${errText(e)}`, true); }
  }
  function currentSegs() { return (state.cur && state.cur.segs) || []; }
  /* ---- 动作迁移分组：一组＝标签＋图池，管多段；驱动随段（seg.drive 唯一真源）；段喂图 ⊆ 组池 ---- */
  function curGroups() { return (state.cur && state.cur.groups) || []; }
  function groupOf(seg) { return curGroups().find((g) => g.id === seg.gid) || null; }
  function newGroupId() {
    const used = new Set(curGroups().map((g) => g.id));
    let n = used.size + 1;
    while (used.has(`G${n}`)) n += 1;
    return `G${n}`;
  }
  function makeGroup(name) {
    const g = { id: newGroupId(), name: name || `组${curGroups().length + 1}`, pool: [] };
    state.cur.groups = [...curGroups(), g];
    return g;
  }
  function segsOfGroup(g) { return currentSegs().filter((s) => s.gid === g.id); }
  // 按组分块（切段表与 04 段卡共用，组序＝建组序）：未归组段并成尾部一块 g:null。
  function segBuckets() {
    const buckets = [];
    const byId = new Map();
    const loose = [];
    currentSegs().forEach((seg, i) => {
      const g = groupOf(seg);
      if (!g) { loose.push([seg, i]); return; }
      let b = byId.get(g.id);
      if (!b) { b = { g, items: [] }; buckets.push(b); byId.set(g.id, b); }
      b.items.push([seg, i]);
    });
    if (loose.length) buckets.push({ g: null, items: loose });
    return buckets;
  }
  // 段挪组＝只换标签：摘掉不属于新池的旧引用；驱动随段，挪组不动驱动
  function moveSegToGroup(seg, g) {
    seg.gid = g.id;
    seg.refs = (seg.refs || []).filter((n) => g.pool.includes(n));
    if (!seg.refs.length) delete seg.refs;
    seg.refsOff = (seg.refsOff || []).filter((n) => seg.refs && seg.refs.includes(n));
    if (!seg.refsOff || !seg.refsOff.length) delete seg.refsOff;
  }

  /* ---- 截取区间：段地图活在 [a,b] 截出来的时间线上，切片时把秒数加回 a ---- */
  function trimA() { return state.trim && state.trim.a > 0 ? MAP.roundSec(state.trim.a) : 0; }
  function fullDur() { return state.buffer ? MAP.roundSec(state.buffer.duration) : state.T; }
  // 喂切段/相对时间线的字幕：整体左移 a 秒（截出来的时间线从 0 起）。
  // 只有真设了止点（b）才按窗口尾裁字幕；没设区间时不裁，保持「末条 > T 就发问」的原判据。
  function effSubs() {
    const b = state.trim && state.trim.b != null ? state.trim.b : null;
    const winLen = b != null ? MAP.roundSec(b - trimA()) : null;
    return MAP.shiftSubs(state.subs, trimA(), winLen);
  }
  // 段秒数（截取坐标）→ 整轨绝对秒数
  function absFrom(sec_) { return MAP.roundSec(trimA() + sec_); }

  /* ================= 渲染入口 ================= */
  function render() {
    syncTabs();
    if (state.view === "work" && state.cur) renderWork();
    else if (state.view === "projects" && !state.flat) renderProjects();
    else renderWorks();
  }

  function renderWork() {
    body.replaceChildren();
    const cur = state.cur;

    const head = el("div", "work-head");
    head.appendChild(btn("btn-ghost btn-mini", "← 作品列表", () => {
      if (state.dirty && !window.confirm("有未保存的改动，离开会丢弃，继续？")) return;
      state.view = "works";
      syncTabs();
      render();
    }));
    head.appendChild(el("h2", "work-title", baseName(cur.name)));
    const metaRow = el("div", "row work-meta");
    if (cur.meta["分支"]) metaRow.appendChild(el("span", "badge", cur.meta["分支"]));
    if (cur.meta["镜头策略"]) metaRow.appendChild(el("span", "badge kind-strategy", cur.meta["镜头策略"]));
    if (state.T != null) metaRow.appendChild(el("span", "badge", "T " + MAP.fmtSec(state.T) + "s"));
    metaRow.appendChild(el("span", "badge", currentSegs().length + " 段"));
    metaRow.appendChild(el("span", "badge", isTransfer() || state.backend !== "api" ? "ComfyUI 出片" : "视频 API 出片"));
    if (state.dirty) metaRow.appendChild(el("span", "warn", "● 有未保存改动"));
    metaRow.appendChild(btn("btn-danger btn-mini", "删除作品", async () => {
      if (!window.confirm(`删除整个「${baseName(cur.name)}」目录（含音频/字幕/成片）？不可恢复。`)) return;
      try {
        await FS.removeTree(state.token, workBase(cur.name));
        state.view = "works";
        state.cur = null;
        tabWork.disabled = true;
        tabWork.textContent = "切段与出片";
        syncTabs();
        if (state.proj === "" && state.view === "works") state.view = "projects"; // 未归类删空→别显空作品页
        await refreshWorks();
      } catch (e) { toast("删除失败：" + errText(e), true); }
    }, `删除 ${workBase(cur.name)}/ 整个目录`));
    head.appendChild(metaRow);
    body.appendChild(head);
    // 占位态：盘扫后台回填中，整页除「返回列表」外无可编辑项——既给明确等待信号，
    // 也避免用户在回填窗口内改元数据被随后到达的 scan 结果覆盖。
    if (cur.scanning) { renderSpin("正在读取作品目录…"); return; }

    // 左＝操作列（素材→切段→时间线→出片→分段），右＝常驻控制台（进度＋预览＋日志）
    const layout = el("div", "work-layout");
    const col = el("div", "work-col");
    col.appendChild(isTransfer() ? renderTransferSource() : renderSourceBlock());
    if (currentSegs().length) {
      col.appendChild(renderCutBlock());
      if (!isTransfer()) col.appendChild(renderTimelineBlock());
      col.appendChild(renderGenBlock());
      const done = currentSegs().filter((s) => DATA.deriveSegState(s, cur, segOpts()) === "已采用").length;
      const secEl = sec(isTransfer() ? "04" : "05", "分段", `${currentSegs().length} 段 · 已采用 ${done}`);
      const blocks = isTransfer() && curGroups().length ? segBuckets() : null;
      if (blocks) {
        const allFolded = blocks.every((b) => state.fold.has(b.g ? b.g.id : ""));
        secEl.appendChild(btn("btn-ghost btn-mini", allFolded ? "展开全部" : "全部收起", () => {
          for (const b of blocks) {
            const k = b.g ? b.g.id : "";
            if (allFolded) state.fold.delete(k); else state.fold.add(k);
          }
          render();
        }));
      }
      col.appendChild(secEl);
      if (blocks) {
        // 与切段表同一组分块、同一折叠态（state.fold）：组头条＝块边界，点它收起/展开本组段卡。
        for (const b of blocks) {
          const key = b.g ? b.g.id : "";
          const folded = state.fold.has(key);
          const blk = el("div", "seg-group");
          const hd = el("div", "seg-grp-head");
          const caret = icon("s-icon-caret");
          if (!folded) caret.classList.add("is-open");
          hd.appendChild(caret);
          hd.appendChild(el("b", "group-tag" + (b.g ? "" : " is-none"), b.g ? `${b.g.id} ${b.g.name}` : "未归组"));
          const ad = b.items.filter(([s]) => DATA.deriveSegState(s, cur, segOpts()) === "已采用").length;
          hd.appendChild(el("span", "hint", `${b.items.length} 段 · 已采用 ${ad}${b.g ? " · 挂驱动 " + b.items.filter(([s]) => s.drive).length + "/" + b.items.length : ""}`));
          hd.addEventListener("click", (e) => {
            if (e.target.closest("button")) return;
            if (state.fold.has(key)) state.fold.delete(key); else state.fold.add(key);
            render();
          });
          blk.appendChild(hd);
          if (!folded) for (const [seg] of b.items) blk.appendChild(renderSegCard(seg));
          col.appendChild(blk);
        }
      } else {
        for (const seg of currentSegs()) col.appendChild(renderSegCard(seg));
      }
    }
    layout.appendChild(col);
    layout.appendChild(renderRail());
    body.appendChild(layout);
  }

  /* ---- 右栏控制台：进度概览 + 聚焦段预览 + 本次日志（全从内存/文件系统现算，不假装历史） ---- */
  function renderRail() {
    const cur = state.cur;
    const rail = el("aside", "rail");
    rail.appendChild(sec(null, "任务进度", "实时"));

    const segs = currentSegs();
    const counts = {};
    for (const s of segs) { const st = DATA.deriveSegState(s, cur, segOpts()); counts[st] = (counts[st] || 0) + 1; }
    const tiles = el("div", "rail-stats");
    for (const [label, val, cls] of [
      ["段数", segs.length, ""],
      ["已采用", counts["已采用"] || 0, "ok"],
      ["待处理", (counts["待出片"] || 0) + (counts["待取舍"] || 0) + (counts["缺提示词"] || 0) + (counts["缺驱动"] || 0) + (counts["待切"] || 0), "warn"],
    ]) {
      const t = el("div", "rail-stat" + (cls ? " " + cls : ""));
      t.appendChild(el("b", null, String(val)));
      t.appendChild(el("span", null, label));
      tiles.appendChild(t);
    }
    rail.appendChild(tiles);

    if (segs.length) {
      const bar = el("div", "rail-bar");
      for (const st of ["待切", "缺驱动", "缺提示词", "待出片", "待取舍", "已采用"]) {
        if (counts[st]) bar.appendChild(el("span", "badge st-" + st, `${st} ${counts[st]}`));
      }
      rail.appendChild(bar);
    }

    // 预览：聚焦段（点段卡标题即聚焦）；没聚焦就挑第一段有片的
    const preview = el("div", "rail-preview");
    let seg = segs.find((s) => s.id === state.focus) || null;
    if (!seg) seg = segs.find((s) => (cur.videos && cur.videos[s.id] && cur.videos[s.id].file) || s.drive) || segs[0] || null;
    if (seg) {
      const vinfo = (cur.videos && cur.videos[seg.id]) || { file: "", versions: [] };
      const cap = el("div", "rail-cap");
      cap.appendChild(el("span", "seg-id", seg.id));
      cap.appendChild(el("span", null, (seg.alias || seg.title || "")));
      cap.appendChild(el("span", "seg-time", `${MAP.fmtSec(seg.from)}–${MAP.fmtSec(seg.to)}s`));
      preview.appendChild(cap);
      if (vinfo.file) {
        const vb = videoBox("rail-video", false);
        preview.appendChild(vb.box);
        attachClip(seg, vinfo.file, vb.vd);
        const vr = el("div", "row");
        vr.appendChild(el("span", "hint", vinfo.pinned ? `已钉 ${vinfo.file}` : `最新 ${vinfo.file}`));
        if (vinfo.versions.length > 1) {
          const sel = document.createElement("select");
          for (const v of [...vinfo.versions].reverse()) {
            const o = el("option", null, v.name); o.value = v.name;
            if (v.name === vinfo.file) o.selected = true;
            sel.appendChild(o);
          }
          sel.addEventListener("change", () => pinAdopted(seg.id, sel.value));
          vr.appendChild(sel);
        } else if (!vinfo.pinned) {
          vr.appendChild(btn("btn-ghost btn-mini", "钉定", () => pinAdopted(seg.id, vinfo.file)));
        }
        preview.appendChild(vr);
      } else if (isTransfer() && seg.drive) {
        const vb = videoBox("rail-video", true);
        preview.appendChild(vb.box);
        attachDrive(seg, vb.vd);
        preview.appendChild(el("p", "hint", `驱动 ${seg.drive}（还没出成片）`));
      } else {
        preview.appendChild(el("p", "gen-note", "这段还没出过片。"));
      }
    } else {
      preview.appendChild(el("p", "gen-note", "先切段，这里显示聚焦段的成片预览。"));
    }
    rail.appendChild(preview);

    // 本次日志：登记层（task-jobs）里本作品的任务流水，刷新/切页仍在；
    // 没有台账（老记录/未载登记层）时退回旧的内存 notes2，绝不做假历史。
    const jobLog = JOBS ? JOBS.list({ module: "motion" })
      .filter((j) => !state.cur || j.work === state.cur.name)
      .flatMap((j) => j.log.map((n) => ({ t: n.t, seg: j.segNo, cls: n.cls, text: n.text })))
      .sort((a, b) => a.t - b.t) : [];
    const notes = jobLog.length ? jobLog.slice(-8).reverse() : Object.entries(state.notes2).map(([id, n]) => ({ seg: id, cls: n.cls, text: n.text }));
    if (notes.length) {
      const log = el("div", "rail-log");
      log.appendChild(el("div", "rail-log-h", jobLog.length ? "本作品日志（任务台账）" : "本次日志"));
      for (const n of notes) {
        log.appendChild(el("p", "rail-log-i " + (n.cls || ""), `${n.seg} ${n.text}`));
      }
      rail.appendChild(log);
    }
    return rail;
  }

  /* ---- 动作迁移：一段一条驱动视频（没有音轨，时长取视频本身） ---- */
  function relayoutTransfer(segs) {
    let acc = 0;
    segs.forEach((s, i) => {
      s.id = MAP.segId(i);
      s.index = i + 1;
      s.from = MAP.fromDeci(acc);
      acc += MAP.toDeci(MAP.roundSec(s.dur || 0));
      s.to = MAP.fromDeci(acc);
      s.dur = MAP.roundSec(s.to - s.from);
      s.kind = "body";
      s.noLyrics = false;
      if (!s.title) s.title = `第 ${i + 1} 段`;
    });
    return acc;
  }
  function uniqueDriveName(name) {
    const used = new Set([...currentSegs().map((s) => s.drive).filter(Boolean), ...(state.cur.driveFiles || [])]);
    if (!used.has(name)) return name;
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    let n = 2;
    while (used.has(`${stem}-${n}${ext}`)) n += 1;
    return `${stem}-${n}${ext}`;
  }

  // 导入驱动视频：每条视频建一个组（组名＝文件名去 ext），并给该组挂首段；同组再加段走组卡「＋加一段」
  async function importDrives(files) {
    const cur = state.cur;
    const segs = currentSegs().slice();
    const over = [];
    let added = 0;
    for (const f of files) {
      const ext = (/\.(mp4|webm|mov|m4v|mkv)$/i.exec(f.name) || [])[1];
      if (!ext) { toast(`「${f.name}」不是 mp4/webm/mov/m4v/mkv，跳过`, true); continue; }
      const dur = await AUD.probeVideoDuration(f);
      const stem = safeName(f.name).replace(/\.[^.]+$/, "") || "drive";
      const fileName = uniqueDriveName(stem + "." + ext.toLowerCase());
      await FS.writeBinary(state.token, workRel(cur.name, `${DATA.DRIVE_DIR}/${fileName}`), f, f.type || "video/mp4");
      (cur.driveFiles = cur.driveFiles || []).push(fileName); // 同批多条互不重名：落盘即记账
      if (dur > MAP.SEG_MAX + 1e-9 || dur < MAP.SEG_MIN - 1e-9) over.push(`${fileName} ${MAP.fmtSec(dur)}s`);
      const g = makeGroup(stem);
      segs.push({
        id: "", index: 0, from: 0, to: 0, dur, kind: "body", noLyrics: false, lines: [],
        prompt: "", contrast: "", title: "", words: "", drive: fileName, gid: g.id,
      });
      added += 1;
    }
    if (!added) return;
    const totalD = relayoutTransfer(segs);
    cur.segs = segs;
    state.T = MAP.fromDeci(totalD);
    state.pick = new Set(segs.map((s) => s.id));
    markDirty();
    render();
    flushSegs();
    if (over.length) toast(`${over.length} 条时长不在 ${MAP.SEG_MIN}–${MAP.SEG_MAX} 秒：${over.join("、")}——确认工作流吃得下`, true);
    else toast(`已导入 ${added} 条驱动视频，各建一组，共 ${segs.length} 段`);
  }

  // 组内加一段：只挂标签，新段不自动拿驱动（自己到切段表/段卡导入）
  function addSegToGroup(g) {
    const segs = currentSegs();
    segs.push({
      id: "", index: 0, from: 0, to: 0, dur: 0, kind: "body", noLyrics: false, lines: [],
      prompt: "", contrast: "", title: "", words: "", drive: "", gid: g.id,
    });
    state.T = MAP.fromDeci(relayoutTransfer(segs));
    state.cur.segs = segs;
    markDirty();
    render();
    flushSegs();
  }

  function delGroup(g) {
    const gone = segsOfGroup(g);
    if (!window.confirm(`删掉组「${g.name}」？组内 ${gone.length} 段一起删掉（要重来可再导入/加段），drive/ 与 refs/ 的文件都不删。`)) return;
    state.cur.groups = curGroups().filter((x) => x !== g);
    state.cur.segs = currentSegs().filter((s) => s.gid !== g.id);
    for (const s of gone) {
      const hit = state.driveClips[s.id];
      if (hit && hit.url) URL.revokeObjectURL(hit.url);
      delete state.driveClips[s.id];
      state.pick.delete(s.id);
      state.open.delete(s.id);
      if (state.focus === s.id) state.focus = "";
    }
    state.T = MAP.fromDeci(relayoutTransfer(currentSegs()));
    markDirty();
    render();
    flushSegs();
  }

  // 组卡＝标签卡：组名（可改）＋图池（导入/摘除）＋本组段（＋加一段）；驱动随段，组不挂驱动
  function renderGroupCard(g) {
    const card = el("div", "panel group-card");
    const hr = el("div", "row");
    const nameInput = document.createElement("input");
    nameInput.className = "group-name";
    nameInput.value = g.name;
    nameInput.addEventListener("input", () => { g.name = safeName(nameInput.value) || g.name; markDirty(); });
    nameInput.addEventListener("change", async () => { nameInput.value = g.name; await flushSegs(); render(); });
    hr.appendChild(el("b", "group-tag", g.id));
    hr.appendChild(nameInput);
    const segs = segsOfGroup(g);
    const wd = segs.filter((s) => s.drive).length;
    hr.appendChild(el("span", "hint", `${segs.length} 段 · 挂驱动 ${wd}/${segs.length} · 池 ${g.pool.length} 张`));
    hr.appendChild(btn("btn-ghost btn-mini", "＋加一段", () => addSegToGroup(g)));
    hr.appendChild(btn("btn-danger btn-mini", "删组", () => delGroup(g), "连组内段一起删，不删文件"));
    card.appendChild(hr);

    const pr = el("div", "ref-strip");
    pr.appendChild(el("span", "ref-cap", "组池"));
    pr.appendChild(filePick("导入图池", "image/*", async (files) => {
      const names = await importRefFiles(files); // 同名自动 -2 改名，绝不覆盖
      for (const n of names) if (!g.pool.includes(n)) g.pool.push(n);
      markDirty(); render(); await flushSegs();
      toast(`已进「${g.name}」池：${names.join("、")}`);
    }, true));
    if (!g.pool.length) pr.appendChild(el("span", "hint", "还没图——本组段卡挑图会是空的"));
    g.pool.forEach((name) => {
      const r = state.refs.find((x) => x.name === name);
      const chip = el("span", "badge ref-pick" + (r ? "" : " is-miss"));
      if (r) chip.appendChild(refThumbNode(r));
      chip.appendChild(el("span", "ref-nm", r ? name : `${name}（文件已不在）`));
      chip.title = r ? "组池成员；段卡里点它才挂到段上。× ＝从池摘除（组内引用它的段一起摘）" : "refs/ 里已找不到，点 × 从池摘除";
      if (r) chip.appendChild(refViewBtn(r));
      const x = el("button", "ref-x", "×");
      x.type = "button";
      x.title = "从本组池摘除（不删磁盘文件；组内段的引用一并摘掉）";
      x.addEventListener("click", (e) => {
        e.stopPropagation();
        g.pool = g.pool.filter((n) => n !== name);
        for (const s of segs) {
          s.refs = (s.refs || []).filter((n) => n !== name);
          if (!s.refs.length) delete s.refs;
          s.refsOff = (s.refsOff || []).filter((n) => n !== name);
          if (!s.refsOff.length) delete s.refsOff;
        }
        markDirty(); render(); flushSegs();
      });
      chip.appendChild(x);
      pr.appendChild(chip);
    });
    card.appendChild(pr);
    return card;
  }

  function renderTransferSource() {
    const wrap = el("div");
    wrap.appendChild(sec("01", "驱动分组", "一组＝标签＋图池，管多段；驱动随段（每段自己挂一条）"));
    const box = el("div", "panel");
    const row = el("div", "row");
    row.appendChild(filePick("导入驱动视频（可多选，每条建一组并挂首段）", "video/*", importDrives, true));
    const withDrive = currentSegs().filter((s) => s.drive).length;
    row.appendChild(el("span", "hint",
      `${curGroups().length} 组 · 挂了 ${withDrive}/${currentSegs().length} 段`
      + (state.T != null ? ` · 合计 ${MAP.fmtSec(state.T)} 秒` : "")));
    const overridden = currentSegs().filter((s) => s.sec != null);
    if (overridden.length) {
      row.appendChild(btn("btn-ghost btn-mini", `恢复默认时长（${overridden.length} 段）`, () => {
        for (const s of overridden) s.sec = null;
        markDirty(); render(); flushSegs();
        toast(`已恢复 ${overridden.length} 段：时长＝各自驱动视频长`);
      }, "清掉手改的出片秒数，逐段回到驱动视频时长"));
    }
    box.appendChild(row);
    box.appendChild(el("p", "hint",
      "组只是标签＋图池：「＋加一段」把段挂进组（不自动带驱动），每段到切段表/段卡自己「换一条/导入驱动」，只动本段、不新建组。"
      + "要改刀口回剪辑软件裁好再导（浏览器不裁视频）。没挂驱动视频的段不能出片——那是纯文生视频，不是动作迁移。"));
    for (const g of curGroups()) box.appendChild(renderGroupCard(g));
    const loose = currentSegs().filter((s) => !s.gid);
    if (loose.length) box.appendChild(el("p", "warn", `有 ${loose.length} 段没归组：${loose.map((s) => s.id).join("、")}——到段卡「并入组」或这里给它们建组。`));
    if (currentSegs().length) {
      box.appendChild(btn("btn-danger btn-mini", "清空切段（保留已导入的视频）", () => {
        if (!window.confirm("清掉切段表？drive/ 与 videos/ 里的文件保留。")) return;
        state.cur.segs = [];
        state.pick = new Set();
        markDirty();
        render();
      }));
    }
    for (const n of state.notes) box.appendChild(el("p", /^⚠/.test(n) ? "warn" : "hint", n));
    if (currentSegs().length) {
      const sr = el("div", "row");
      sr.appendChild(btn("btn-ghost", "保存作品与段.md", () => saveAll().catch((e) => toast(errText(e), true))));
      box.appendChild(sr);
    }
    wrap.appendChild(box);
    return wrap;
  }

  /* ---- 素材区：音频 / 字幕 / T / 切段 ---- */
  function renderSourceBlock() {
    const wrap = el("div");
    wrap.appendChild(sec("01", "原素材与切段", "先导音轨定 T，再按字幕气口或秒数切段"));
    const box = el("div", "panel");
    const fields = el("div", "fields");

    const af = el("div", "field");
    af.appendChild(el("label", null, `音轨（存 ${DATA.AUDIO_DIR}/）`));
    const aRow = el("div", "row");
    aRow.appendChild(el("span", null, state.cur.meta["音频"] || "未导入"));
    aRow.appendChild(filePick("导入音轨", "audio/*", async (file) => {
      const name = safeName(file.name);
      await FS.writeBinary(state.token, workRel(state.cur.name, `${DATA.AUDIO_DIR}/${name}`), file, file.type || "audio/mpeg");
      state.cur.meta["音频"] = name;
      state.buffer = null;
      state.wave = null;
      state.waveBusy = true;
      state.trim = { a: 0, b: null }; // 换轨＝整轨重来，旧区间作废
      markDirty();
      render();
      await ensureBuffer(file);
      if (state.buffer) state.T = MAP.roundSec(state.buffer.duration);
      render();
      if (state.T != null) toast(`音轨已导入，时长 ${MAP.fmtSec(state.T)} 秒（以播放器里这条轨为准，T 可手改）`);
    }));
    af.appendChild(aRow);
    fields.appendChild(af);

    const sf = el("div", "field");
    sf.appendChild(el("label", null, "字幕 SRT/VTT（可无 → 按秒均分）"));
    const sRow = el("div", "row");
    sRow.appendChild(el("span", null, state.subName ? `${state.subName} · ${state.subs.length} 条` : "无字幕"));
    sRow.appendChild(filePick("导入字幕", ".srt,.vtt,text/plain", async (file) => {
      const name = safeName(file.name);
      const text = await file.text();
      await FS.writeText(state.token, workRel(state.cur.name, name), text);
      state.subName = name;
      state.cur.meta["字幕"] = name;
      state.subs = MAP.parseSubtitles(text);
      markDirty();
      toast(`字幕解析出 ${state.subs.length} 条` + (state.subs.length ? "" : "（一条没认出来，检查格式）"));
      render();
    }));
    if (state.subName) {
      sRow.appendChild(btn("btn-ghost btn-mini", "清除", async () => {
        try { await FS.removeFile(state.token, workRel(state.cur.name, state.cur.meta["字幕"])); } catch (_) { /* 文件本来不在 */ }
        state.subs = [];
        state.subName = "";
        delete state.cur.meta["字幕"];
        markDirty();
        render();
      }));
    }
    sf.appendChild(sRow);
    fields.appendChild(sf);

    const tf = el("div", "field");
    tf.appendChild(el("label", null, "总时长 T（秒，一位小数）"));
    const tInput = document.createElement("input");
    tInput.type = "text";
    tInput.inputMode = "decimal";
    tInput.value = state.T != null ? String(state.T) : "";
    tInput.style.width = "96px";
    tInput.addEventListener("change", () => {
      const v = Number(tInput.value.trim());
      if (!Number.isFinite(v) || v <= 0) {
        toast("T 得是正数秒（一位小数），不用字幕最后一条冒充", true);
        tInput.value = state.T != null ? String(state.T) : "";
        return;
      }
      state.T = MAP.roundSec(v);
      markDirty();
      render();
    });
    tf.appendChild(tInput);
    fields.appendChild(tf);

    box.appendChild(fields);
    if (state.buffer) box.appendChild(renderTrimPlayer());
    if (state.waveBusy) {
      const p = el("p", "hint");
      p.appendChild(el("span", "spin"));
      p.appendChild(document.createTextNode("解码音频、算波形…（大轨要几秒）"));
      box.appendChild(p);
    }

    // 创作口径（落作品.md，进每一段素材包，不用每段重贴）：镜头策略三选 + 歌曲名 + 表演要求 + 场景参考
    box.appendChild(renderDirectionFields());

    const cutRow = el("div", "row");
    cutRow.appendChild(btn("btn-primary", effSubs().length ? "按字幕气口切段" : "按秒均分切段（无字幕）", () => {
      if (state.T == null) { toast("先导入音轨，或手动填总时长 T", true); return; }
      const r = MAP.planSegments({ subs: effSubs(), T: state.T, branch: branchIdFromCn(state.cur.meta["分支"]) });
      if (!r.ok) { toast(r.question, true); return; }
      const oldByKey = {};
      const oldById = {};
      for (const s of currentSegs()) { oldByKey[`${s.from}-${s.to}`] = s; oldById[s.id] = s; }
      for (const s of r.segments) {
        const keep = oldByKey[`${s.from}-${s.to}`] || null;
        const byId = oldById[s.id];
        if (keep) {
          s.prompt = keep.prompt; s.contrast = keep.contrast; s.title = keep.title; s.alias = keep.alias;
          s.words = (keep.words && !s.noLyrics) ? keep.words : s.lines.join(" ");
        } else if (byId && s.noLyrics === byId.noLyrics) {
          // 同序号同无词属性：留旧正文，重切一次不丢一遍词
          s.prompt = byId.prompt; s.contrast = byId.contrast; s.title = byId.title; s.alias = byId.alias; s.words = s.lines.join(" ");
        } else {
          s.words = s.lines.join(" ");
          s.title = s.noLyrics ? (s.kind === "prelude" ? r.preludeName : s.kind === "tail" ? r.tailName : "间奏") : `第 ${s.index} 段`;
          s.prompt = ""; s.contrast = "";
        }
        // 参考图现在只活在段上：重切（刀口微挪/重新均分）别把每段挂好的图洗掉
        const refSrc = keep && keep.refs ? keep : (byId && byId.refs ? byId : null);
        if (refSrc) { s.refs = refSrc.refs.slice(); s.refsOff = (refSrc.refsOff || []).slice(); }
        const apiSrc = keep && keep.apiRefs ? keep : (byId && byId.apiRefs ? byId : null);
        if (apiSrc) { s.apiRefs = apiSrc.apiRefs.slice(); s.apiNote = apiSrc.apiNote || ""; s.driveFrame = apiSrc.driveFrame; }
      }
      state.cur.segs = r.segments;
      state.notes = r.notes;
      state.pick = new Set(r.segments.map((s) => s.id));
      state.open = new Set();
      markDirty();
      render();
    }));
    if (currentSegs().length) {
      cutRow.appendChild(btn("btn-ghost", "保存作品与段.md", () => saveAll().catch((e) => toast(errText(e), true))));
    }
    box.appendChild(cutRow);

    for (const n of state.notes) box.appendChild(el("p", /^⚠/.test(n) ? "warn" : "hint", n));
    wrap.appendChild(box);
    return wrap;
  }

  async function ensureBuffer(file) {
    if (state.buffer) return state.buffer;
    if (!file && state.cur.meta["音频"]) {
      file = await FS.readBlob(state.token, workRel(state.cur.name, `${DATA.AUDIO_DIR}/${state.cur.meta["音频"]}`));
    }
    if (!file) throw new Error("没有音轨可解码");
    // 整轨 objectURL 给 <audio> 试听（与解码各走各的：decodeBlob 已消费 file 的 arrayBuffer，
    // 但 Blob 本身可重复读，URL 另建一份不冲突）。换轨才重建。
    if (state.audioName !== state.cur.meta["音频"]) {
      if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
      state.audioUrl = URL.createObjectURL(file instanceof Blob ? file : new Blob([file]));
      state.audioName = state.cur.meta["音频"];
    }
    state.buffer = await AUD.decodeBlob(file);
    state.waveBusy = false;
    const ch = state.buffer.getChannelData(0);
    const BUCKETS = 72;
    const step = Math.floor(ch.length / BUCKETS) || 1;
    const peaks = [];
    for (let i = 0; i < BUCKETS; i += 1) {
      let peak = 0;
      for (let j = i * step; j < Math.min(i * step + step, ch.length); j += 1) peak = Math.max(peak, Math.abs(ch[j]));
      peaks.push(peak);
    }
    state.wave = peaks;
    return state.buffer;
  }

  /* ---- 主音频截取区间：整轨太长（前奏杂音/尾部静音/只做副歌）时先框 [a,b]，
         段地图活在截出来的时间线上（0 起）。切片时 absFrom() 把秒数加回 a。 ---- */
  function renderTrimPlayer() {
    const wrap = el("div", "trim");
    const full = fullDur();
    if (!state.audioUrl || !full) {
      wrap.appendChild(el("p", "hint", "导入音轨后这里出现播放器：拖到想开始的位置点「设为开始」，尾部同理设「设为结束」。"));
      return wrap;
    }
    const a = trimA();
    const b = state.trim.b != null ? state.trim.b : full;

    // 波形画布：整轨峰值，[a,b] 之外压暗，切点竖线按绝对秒落位
    const cv = document.createElement("canvas");
    const W = 720; const H = 88;
    cv.width = W; cv.height = H;
    cv.className = "wave-cv";
    wrap.appendChild(el("div", "wave")).appendChild(cv);
    const paint = (playSec) => {
      const ctx = cv.getContext("2d");
      ctx.clearRect(0, 0, W, H);
      const peaks = state.wave || [];
      const bw = W / (peaks.length || 1);
      for (let i = 0; i < peaks.length; i += 1) {
        const h = Math.max(2, peaks[i] * (H - 14));
        const t = (i / peaks.length) * full;
        const inWin = t >= a - 1e-9 && t <= b + 1e-9;
        ctx.fillStyle = inWin ? "#9aa1af" : "#3a3d44"; // 窗口外压暗＝被截掉的素材
        ctx.fillRect(Math.round(i * bw + 1), Math.round((H - h) / 2), Math.max(2, Math.round(bw - 2)), Math.round(h));
      }
      // 窗口两侧边界（金＝截取框）
      ctx.strokeStyle = "#e0a34a"; ctx.lineWidth = 2;
      for (const edge of [a, b]) {
        const x = Math.round((edge / full) * W);
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
      }
      // 切点竖线（段活在截取时间线上，落位要加回 a）
      ctx.strokeStyle = "rgba(122,180,255,0.85)"; ctx.lineWidth = 1.5;
      for (const s of currentSegs()) {
        const x = Math.round((absFrom(s.to) / full) * W);
        if (x > 0 && x < W) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
      }
      // 播放头
      if (playSec != null) {
        ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5;
        const x = Math.round((playSec / full) * W);
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
      }
    };
    paint(null);

    const au = document.createElement("audio");
    au.controls = true;
    au.src = state.audioUrl;
    au.className = "trim-audio";
    state.audioEl = au;
    au.addEventListener("loadedmetadata", () => {
      // 重渲染（设边界/改 T）别把播放头弹回 0：恢复到上次位置
      if (state.audioPos > 0 && Number.isFinite(au.duration) && state.audioPos < au.duration) {
        try { au.currentTime = state.audioPos; } catch (_) {}
      }
    });
    au.addEventListener("timeupdate", () => {
      state.audioPos = au.currentTime;
      posEl.textContent = `${MAP.fmtSec(au.currentTime)} / ${MAP.fmtSec(full)}s`;
      paint(au.currentTime);
      // 播到窗口止点自动停（只试听截取片段时用）
      if (state.trimAudition && state.trim.b != null && au.currentTime >= state.trim.b - 0.05) {
        au.pause(); state.trimAudition = false;
      }
    });
    wrap.appendChild(au);

    const posEl = el("span", "trim-pos", `${MAP.fmtSec(state.audioPos || 0)} / ${MAP.fmtSec(full)}s`);
    const row = el("div", "row");
    row.appendChild(posEl);
    row.appendChild(btn("btn-ghost btn-mini", "以播放位置设为开始", () => {
      const t = MAP.roundSec(au.currentTime);
      if (state.trim.b != null && t >= state.trim.b) { toast("开始点要在结束点前面", true); return; }
      state.trim.a = t;
      onTrimChanged();
    }));
    row.appendChild(btn("btn-ghost btn-mini", "以播放位置设为结束", () => {
      const t = MAP.roundSec(au.currentTime);
      if (t <= trimA()) { toast("结束点要在开始点后面", true); return; }
      state.trim.b = t >= full - 0.05 ? null : t;
      onTrimChanged();
    }));
    row.appendChild(btn("btn-ghost btn-mini", "试听截取片段", () => {
      au.currentTime = trimA();
      state.trimAudition = true;
      au.play().catch((e) => toast("浏览器拦了自动播放，点一下播放键再试听：" + errText(e), true));
    }));
    if (trimA() > 0 || state.trim.b != null) {
      row.appendChild(btn("btn-ghost btn-mini", "清除区间（用整轨）", () => {
        state.trim = { a: 0, b: null };
        onTrimChanged();
      }));
    }
    wrap.appendChild(row);

    const winLen = MAP.roundSec(b - a);
    wrap.appendChild(el("p", "hint",
      (a > 0 || state.trim.b != null)
        ? `截取区间 ${MAP.fmtSec(a)}–${MAP.fmtSec(b)}s（工作时长 ${MAP.fmtSec(winLen)} 秒）。切段、切片、素材包都按这段算；出片时自动加回 ${MAP.fmtSec(a)} 秒偏移，喂工作流的仍是本段音频。`
        : `整轨 ${MAP.fmtSec(full)} 秒全用（没截区间）。`));
    return wrap;
  }

  // 改区间＝工作时长跟着变；旧切段活在旧坐标上，必须重切才对齐
  function onTrimChanged() {
    const full = fullDur();
    const a = trimA();
    const b = state.trim.b != null ? state.trim.b : full;
    state.T = MAP.roundSec(b - a);
    if (currentSegs().length) {
      state.cur.segs = [];
      state.pick = new Set();
      state.notes = ["改了截取区间，切段表已清空——按新区间重新切段。"];
    }
    markDirty();
    render();
  }

  /* ---- 创作口径区：镜头策略 / 歌曲名 / 表演要求 / 场景参考（全落 作品.md） ---- */
  const SHOT_STRATEGIES = [
    ["一镜到底", "整片一个机位不切，靠动作和运镜撑"],
    ["自动切换", "同场景多机位自动切，不换地点"],
    ["剧情 MV", "一段一景可跨场景，按画面叙事走"],
  ];
  function renderDirectionFields() {
    const meta = state.cur.meta;
    const wrap = el("div", "dir-block");
    wrap.appendChild(el("div", "dir-h", "创作口径（写进 作品.md，每段素材包自动带上）"));

    const f1 = el("div", "field");
    f1.appendChild(el("label", null, "镜头策略"));
    const chips = el("div", "chips");
    for (const [name, hint] of SHOT_STRATEGIES) {
      const c = btn("chip" + (meta["镜头策略"] === name ? " is-on" : ""), name, () => {
        meta["镜头策略"] = meta["镜头策略"] === name ? "" : name;
        markDirty(); render();
      }, hint);
      chips.appendChild(c);
    }
    f1.appendChild(chips);
    f1.appendChild(el("span", "hint", "这只决定素材包里给模型的口径（换不换场景），不假装能直接控制模型——真能控的是提示词文字。"));
    wrap.appendChild(f1);

    const row2 = el("div", "fields");
    const fs = el("div", "field");
    fs.appendChild(el("label", null, "歌曲名（可空）"));
    const song = document.createElement("input");
    song.className = "wide";
    song.value = meta["歌曲名"] || "";
    song.placeholder = "如：林俊杰 杀手 女声版";
    song.addEventListener("input", () => { meta["歌曲名"] = song.value; markDirty(); });
    fs.appendChild(song);
    row2.appendChild(fs);

    const fc = el("div", "field");
    fc.appendChild(el("label", null, "场景参考图（可空，只存 refs/ 并记名；出片喂哪几张图仍由每段自己勾）"));
    const cRow = el("div", "row");
    cRow.appendChild(el("span", null, meta["场景参考"] || "未选"));
    cRow.appendChild(filePick("选场景图", "image/*", async (file) => {
      const names = await importRefFiles([file]);
      meta["场景参考"] = names[0];
      markDirty(); render(); await flushWorkMeta();
    }));
    if (meta["场景参考"]) {
      cRow.appendChild(btn("btn-ghost btn-mini", "清除", () => {
        delete meta["场景参考"]; markDirty(); render();
      }));
    }
    fc.appendChild(cRow);
    row2.appendChild(fc);
    wrap.appendChild(row2);

    const fb = el("div", "field");
    fb.appendChild(el("label", null, "内容与表演要求（可空，进每段素材包，不用每段重贴）"));
    const brief = document.createElement("textarea");
    brief.className = "seg-ta small";
    brief.rows = 2;
    brief.value = meta["表演要求"] || "";
    brief.placeholder = "如：酷酷的风格，眼神别躲镜头；副歌情绪起来";
    brief.addEventListener("input", () => { meta["表演要求"] = brief.value; markDirty(); });
    fb.appendChild(brief);
    wrap.appendChild(fb);
    return wrap;
  }

  // refs/ 重扫：refs/ ＝所有段参考图的存放目录（不再自动喂给每段，喂图只认各段 seg.refs）
  async function reloadRefs() {
    try {
      const l = await FS.listDir(state.token, workRel(state.cur.name, DATA.REFS_DIR));
      state.refs = l.files
        .filter((f) => /\.(png|jpe?g|webp)$/i.test(f.name))
        .map((f) => ({ name: f.name, path: workRel(state.cur.name, `${DATA.REFS_DIR}/${f.name}`) }));
    } catch (_) { state.refs = []; }
  }
  // 同名不覆盖：refs/ 平铺共用，命中盘上已有名 → 自动改名 img-13-2.png（组池按名引用，改名后挂新名）
  function uniqueRefName(name) {
    const used = new Set(state.refs.map((r) => r.name));
    if (!used.has(name)) return name;
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    let n = 2;
    while (used.has(`${stem}-${n}${ext}`)) n += 1;
    return `${stem}-${n}${ext}`;
  }
  // 导入参考图统一入口：落盘进 refs/（同名自动改名，绝不覆盖）→ 重扫 → 返回新名
  async function importRefFiles(files) {
    const names = [];
    for (const f of files) {
      const name = uniqueRefName(safeName(f.name));
      await FS.writeBinary(state.token, workRel(state.cur.name, `${DATA.REFS_DIR}/${name}`), f, f.type || "image/png");
      if (!names.includes(name)) names.push(name);
    }
    await reloadRefs();
    return names;
  }
  // 图池逐张删：refs/ 是共用存放处，可能多段引用 → 删文件后那些段引用变红虚线悬空，各自点 × 摘
  async function delPoolRef(r) {
    const users = currentSegs().filter((s) => (s.refs || []).includes(r.name)).map((s) => s.id);
    const msg = users.length
      ? `从 refs/ 删掉「${r.name}」？\n它正被 ${users.join("、")} 引用，删后这些段会显示红色失效项，需各自点 × 摘掉引用。\n（只删这一个文件，不可恢复）`
      : `从 refs/ 删掉「${r.name}」？（没有任何段引用，只删这一个文件，不可恢复）`;
    if (!window.confirm(msg)) return;
    try { await FS.removeFile(state.token, r.path); }
    catch (e) { toast(`删除失败：${errText(e)}`, true); return; }
    const u = state.refThumbs[r.name];
    if (u) URL.revokeObjectURL(u);
    delete state.refThumbs[r.name];
    await reloadRefs();
    markDirty(); render();
    toast(`已删「${r.name}」`);
  }
  // 缩略图：读盘失败（并发大图偶发）以前把 "" 永久缓存住 → 之后 src="" 渲染成破图＋alt 裸奔。
  // 现在失败不占缓存（下次渲染重试，最多 3 次），且只给占位格，绝不让 alt 文字摊出来。
  function refThumbUrl(r) {
    if (state.refThumbs[r.name]) return state.refThumbs[r.name];
    if ((state.refTried[r.name] | 0) >= 3) return "";
    state.refTried[r.name] = (state.refTried[r.name] | 0) + 1;
    FS.readBlob(state.token, r.path).then((b) => {
      if (!b || !b.size) { failRef(r.name, "文件是空的"); return; }
      const u = URL.createObjectURL(b);
      state.refThumbs[r.name] = u;
      delete state.refBad[r.name];
      for (const im of body.querySelectorAll(`img[data-ref="${CSS.escape(r.name)}"]`)) im.src = u;
    }).catch(() => failRef(r.name, "读不出文件"));
    return "";
  }
  function failRef(name, why) {
    state.refBad[name] = why;
    for (const im of body.querySelectorAll(`img[data-ref="${CSS.escape(name)}"]`)) {
      const c = im.closest(".ref-pick");
      const ph = el("span", "ref-noimg", "无预览");
      ph.title = `${name}：${why}，出片会跳过这张（重试请重开作品）`;
      im.replaceWith(ph);
      if (c) c.title = ph.title;
    }
  }

  /* ---- 出词附图（apirefs/）：骨架出词单独导入，不进组池/refs，只给文本 API 看 ---- */
  async function reloadApiRefs() {
    if (!state.cur) { state.apiRefsList = []; return; }
    try {
      const l = await FS.listDir(state.token, workRel(state.cur.name, DATA.APIREFS_DIR));
      state.apiRefsList = l.files
        .filter((f) => /\.(png|jpe?g|webp)$/i.test(f.name))
        .map((f) => ({ name: f.name, path: workRel(state.cur.name, `${DATA.APIREFS_DIR}/${f.name}`) }));
    } catch (_) { state.apiRefsList = []; }
  }
  async function importApiRefFiles(files) {
    const names = [];
    const used = new Set(state.apiRefsList.map((r) => r.name));
    for (const f of files) {
      let name = safeName(f.name);
      if (used.has(name)) { // 同名不覆盖（refs/ 同口径）：落 apirefs/x-2.png
        const dot = name.lastIndexOf(".");
        const stem = dot > 0 ? name.slice(0, dot) : name;
        const ext = dot > 0 ? name.slice(dot) : "";
        let n = 2;
        while (used.has(`${stem}-${n}${ext}`)) n += 1;
        name = `${stem}-${n}${ext}`;
      }
      await FS.writeBinary(state.token, workRel(state.cur.name, `${DATA.APIREFS_DIR}/${name}`), f, f.type || "image/png");
      used.add(name);
      names.push(name);
    }
    await reloadApiRefs();
    return names;
  }
  // 缩略图/大图缓存按 refs 名分键——apirefs/ 可能与 refs/ 同名，键加前缀防互抢
  const apiThumbRef = (r) => ({ name: "ap:" + r.name, path: r.path });

  // 缩略图节点：已知读不出（空文件/损坏）就给占位格，别让破图把 alt 文字摊出来
  function refThumbNode(r) {
    if (state.refBad[r.name]) {
      const ph = el("span", "ref-noimg", "无预览");
      ph.title = `${r.name}：${state.refBad[r.name]}，出片会跳过这张（重试请重开作品）`;
      return ph;
    }
    const th = el("img", "ref-th");
    th.alt = "";
    th.dataset.ref = r.name;
    const u = refThumbUrl(r);
    if (u) th.src = u;
    th.addEventListener("error", () => failRef(r.name, "预览解码失败"));
    return th;
  }

  // 参考图大图弹层（点遮罩 / Esc / 右上 × 关闭）。复用已缓存的缩略图 objectURL，不重复读盘。
  // 入口＝chip 上的放大镜按钮（点 chip 本体＝选中/取消挂载，不弹预览）。
  let refOverlay = null;
  function closeRefPreview() {
    if (!refOverlay) return;
    const ov = refOverlay;
    refOverlay = null;
    ov._onKey && document.removeEventListener("keydown", ov._onKey);
    ov.remove(); // objectURL 属 state.refThumbs 缓存，此处不 revoke
  }
  async function openRefPreview(r) {
    closeRefPreview();
    let url = state.refThumbs[r.name];
    if (!url) {
      // 缩略图还没读出来（图池折叠时不渲染）→ 现读一张并归入缓存，后续复用、删除时统一 revoke
      url = await FS.readBlob(state.token, r.path).then((b) => (b && b.size ? URL.createObjectURL(b) : "")).catch(() => "");
      if (!url) { toast(`${r.name}：读不出文件，看不了大图`, true); return; }
      state.refThumbs[r.name] = url;
      delete state.refBad[r.name];
    }
    const ov = el("div", "ref-overlay");
    ov.appendChild(el("div", "ref-overlay-cap", r.name));
    const img = el("img", "ref-overlay-img");
    img.src = url;
    img.alt = r.name;
    ov.appendChild(img);
    const close = btn("btn-ghost ref-overlay-close", "✕ 关闭", () => closeRefPreview());
    ov.appendChild(close);
    const onKey = (e) => { if (e.key === "Escape") closeRefPreview(); };
    ov._onKey = onKey;
    document.addEventListener("keydown", onKey);
    ov.addEventListener("click", (e) => { if (e.target === ov) closeRefPreview(); });
    refOverlay = ov;
    document.body.appendChild(ov);
  }
  // chip 上的「看大图」小按钮：× 与点本体都是移除，预览得有独立入口
  function refViewBtn(r) {
    const b = el("button", "ref-view");
    b.type = "button";
    b.title = "看大图（点 chip 本身＝取消挂载）";
    b.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>';
    b.addEventListener("click", (e) => { e.stopPropagation(); openRefPreview(r); });
    return b;
  }

  // 本段实际喂的参考图：只认段自己的 seg.refs（全局参考图条已删）去掉已挂未选的 refsOff；refs/ 里已删的名过滤掉
  function segRefItems(seg) {
    const names = seg && seg.refs;
    if (!names || !names.length) return [];
    const off = new Set(seg.refsOff || []);
    return names.filter((n) => !off.has(n)).map((n) => state.refs.find((r) => r.name === n)).filter(Boolean);
  }

  /* ---- 切段表：改「起」＝挪上一段的刀口，全表始终无缝无洞 ---- */
  function renderCutBlock() {
    const tr_ = isTransfer();
    const wrap = el("div");
    wrap.appendChild(sec("02", "切段表", `每段 ${MAP.SEG_MIN}–${MAP.SEG_MAX} 秒 · 红＝越界`));
    const box = el("div", "panel");
    box.appendChild(el("p", "hint", tr_
      ? "时长来自本段驱动视频，这里只看不改（改了秒数不会让视频变短）。按组分块，点组头收起/展开。每行「驱动视频」列可就地操作：「换一条」只换本段驱动（不建组、不动同组他段），「摘掉」清本段驱动仍留组，「删除」只删本行。"
      : "改「起」＝把上一段末尾的刀口挪到这；改「止」＝下一段起点跟着走，永远无缝。"));

    const table = el("table", "cut-table");
    const thead = el("thead");
    const hr = el("tr");
    for (const h of tr_ ? ["段", "起（秒）", "止（秒）", "时长", "驱动视频"] : ["段", "起（秒）", "止（秒）", "时长", "本段词"]) hr.appendChild(el("th", null, h));
    thead.appendChild(hr);
    table.appendChild(thead);
    const tbody = el("tbody");
    const segs = currentSegs();

    const rowOf = (seg, i, sub) => {
      const tr = el("tr");
      if (sub) tr.classList.add("seg-sub");
      const dur = MAP.roundSec(seg.to - seg.from);
      if (dur < MAP.SEG_MIN - 1e-9 || dur > MAP.SEG_MAX + 1e-9) tr.classList.add("bad");
      const idTd = el("td");
      idTd.appendChild(el("span", "seg-id", seg.id));
      if (!tr_ && seg.noLyrics) {
        idTd.appendChild(document.createTextNode(" "));
        idTd.appendChild(el("span", "badge kind-" + seg.kind, seg.kind === "silent" ? "间奏" : ""));
      }
      tr.appendChild(idTd);

      const mk = (val, isTo) => {
        const td = el("td");
        if (tr_) { td.appendChild(el("span", "tval", MAP.fmtSec(val))); return td; }
        const input = document.createElement("input");
        input.value = String(MAP.fmtSec(val));
        input.addEventListener("change", () => {
          const v = Number(input.value.trim());
          if (!Number.isFinite(v) || v < 0) { toast("切点得是非负秒数", true); input.value = String(MAP.fmtSec(val)); return; }
          applyCutEdit(i, isTo, MAP.roundSec(v));
        });
        td.appendChild(input);
        return td;
      };
      tr.appendChild(mk(seg.from, false));
      tr.appendChild(mk(seg.to, true));
      tr.appendChild(el("td", "dur", MAP.fmtSec(dur) + "s"));

      const wTd = el("td");
      if (tr_) {
        // 驱动随段：换一条/导入只动本段 drive+dur（不建组、不动兄弟段）；摘掉＝清本段驱动仍留组；删除仅删本行。
        const dr = el("div", "drive-cell");
        dr.appendChild(el("span", seg.drive ? "dname" : "dnone",
          seg.drive ? seg.drive : "未挂驱动视频"));
        if (seg.drive) {
          dr.appendChild(filePick("换一条", "video/*", (f) => setSegDrive(seg, f).catch((e) => toast(errText(e), true))));
          dr.appendChild(btn("btn-ghost btn-mini", "摘掉", () => {
            if (!window.confirm(`清掉 ${seg.id} 的驱动「${seg.drive}」？该段变「缺驱动」（仍在组里，文件不删）。`)) return;
            removeDrive(seg);
          }));
        } else {
          dr.appendChild(filePick("导入驱动", "video/*", (f) => setSegDrive(seg, f).catch((e) => toast(errText(e), true))));
        }
        dr.appendChild(btn("btn-danger btn-mini", "删除", () => delSegRow(seg), "只删本行（段），drive/ 与 videos/ 文件保留"));
        wTd.appendChild(dr);
      } else {
        const wInput = document.createElement("input");
        wInput.className = "wide";
        wInput.value = seg.words || (seg.lines || []).join(" ");
        wInput.addEventListener("input", () => { seg.words = wInput.value; markDirty(); scheduleFlushSegs(); });
        wInput.addEventListener("blur", () => { clearTimeout(segFlushTimer); flushSegs(); });
        wTd.appendChild(wInput);
      }
      tr.appendChild(wTd);
      return tr;
    };

    if (tr_ && curGroups().length) {
      // 按组分块：组头行（点＝收起/展开，收起只藏行不动数据）＋成员段行缩进；没归组的段并到尾部「未归组」块。
      for (const b of segBuckets()) {
        const key = b.g ? b.g.id : "";
        const folded = state.fold.has(key);
        const gr = el("tr", "grp-row");
        const gt = el("td");
        gt.colSpan = 5;
        const bar = el("div", "grp-bar");
        const caret = icon("s-icon-caret");
        if (!folded) caret.classList.add("is-open");
        bar.appendChild(caret);
        bar.appendChild(el("b", "group-tag" + (b.g ? "" : " is-none"), b.g ? `${b.g.id} ${b.g.name}` : "未归组"));
        const sumD = b.items.reduce((a, [s]) => a + MAP.toDeci(MAP.roundSec(s.to - s.from)), 0);
        bar.appendChild(el("span", "hint", `${b.items.length} 段 · 合计 ${MAP.fmtSec(sumD / 10)}s${b.g ? " · 挂驱动 " + b.items.filter(([s]) => s.drive).length + "/" + b.items.length : ""}`));
        if (b.g) {
          bar.appendChild(btn("btn-ghost btn-mini", "＋加一段", () => addSegToGroup(b.g)));
          bar.appendChild(btn("btn-danger btn-mini", "删组", () => delGroup(b.g), "连组内段一起删，不删文件"));
        }
        gt.appendChild(bar);
        gr.appendChild(gt);
        gr.addEventListener("click", (e) => {
          if (e.target.closest("button")) return;
          if (state.fold.has(key)) state.fold.delete(key); else state.fold.add(key);
          render();
        });
        tbody.appendChild(gr);
        if (!folded) for (const [seg, i] of b.items) tbody.appendChild(rowOf(seg, i, true));
      }
    } else {
      segs.forEach((seg, i) => tbody.appendChild(rowOf(seg, i, false)));
    }
    table.appendChild(tbody);
    box.appendChild(table);

    if (tr_) {
      box.appendChild(el("p", "cut-sum", `合计 ${MAP.fmtSec(sumDeci() / 10)} s = 各条驱动视频时长相加`));
    } else {
      const sum = sumDeci();
      const tD = state.T != null ? MAP.toDeci(state.T) : null;
      const line = el("p", "cut-sum" + (tD != null && sum !== tD ? " bad" : ""));
      line.textContent = `Σ段时长 ${MAP.fmtSec(sum / 10)} s`
        + (tD != null ? ` · T ${MAP.fmtSec(tD / 10)} s · ${sum === tD ? "✓ 对得上" : "✗ 对不上——末段止点要贴到 T"}` : " · T 未填");
      box.appendChild(line);
    }
    wrap.appendChild(box);
    return wrap;
  }

  // 驱动随段：换一条/导入/单独挂＝只写本段 drive+dur，不动 gid、不建组、不碰兄弟段（旧文件留 drive/ 不删）。
  async function setSegDrive(seg, file) {
    const ext = (/\.(mp4|webm|mov|m4v|mkv)$/i.exec(file.name) || [])[1];
    if (!ext) { toast("驱动视频得是 mp4/webm/mov/m4v/mkv", true); return; }
    const dur = await AUD.probeVideoDuration(file);
    const fileName = uniqueDriveName(DATA.driveFileName(seg.id, ext));
    await FS.writeBinary(state.token, workRel(state.cur.name, `${DATA.DRIVE_DIR}/${fileName}`), file, file.type || "video/mp4");
    (state.cur.driveFiles = state.cur.driveFiles || []).push(fileName);
    seg.drive = fileName;
    seg.dur = dur;
    const hit = state.driveClips[seg.id];
    if (hit && hit.url) URL.revokeObjectURL(hit.url);
    delete state.driveClips[seg.id];
    state.T = MAP.fromDeci(relayoutTransfer(currentSegs()));
    if (dur > MAP.SEG_MAX + 1e-9 || dur < MAP.SEG_MIN - 1e-9) toast(`新驱动 ${MAP.fmtSec(dur)}s，越出 ${MAP.SEG_MIN}–${MAP.SEG_MAX} 秒（红），确认工作流吃得下`, true);
    markDirty();
    render();
    await flushSegs();
  }
  // 摘掉＝只清本段驱动（仍在组里），不删文件；退组走「移出本组」。
  function removeDrive(seg) {
    seg.drive = "";
    const hit = state.driveClips[seg.id];
    if (hit && hit.url) URL.revokeObjectURL(hit.url);
    delete state.driveClips[seg.id];
    markDirty();
    render();
    flushSegs();
  }
  // 移出本组＝只摘标签（驱动保留），段落进「未归组」桶。
  function detachGroup(seg) {
    seg.gid = "";
    markDirty();
    render();
    flushSegs();
  }
  // 切段表「删除」＝只删本行（段），重排剩余段；drive/ 与 videos/ 文件保留（手动删），
  // 留下的空组壳不删（标签还在，可再「＋加一段」补回）。
  function delSegRow(seg) {
    if (!window.confirm(`删掉 ${seg.id}？仅从切段表移除本段，drive/ 与 videos/ 里的文件保留。`)) return;
    state.cur.segs = currentSegs().filter((s) => s !== seg);
    const hit = state.driveClips[seg.id];
    if (hit && hit.url) URL.revokeObjectURL(hit.url);
    delete state.driveClips[seg.id];
    state.pick.delete(seg.id);
    state.open.delete(seg.id);
    if (state.focus === seg.id) state.focus = "";
    state.T = MAP.fromDeci(relayoutTransfer(currentSegs()));
    markDirty();
    render();
    flushSegs();
  }
  function sumDeci() {
    return currentSegs().reduce((acc, s) => acc + MAP.toDeci(MAP.roundSec(s.to - s.from)), 0);
  }
  function applyCutEdit(i, isTo, v) {
    const segs = currentSegs();
    if (i === 0 && !isTo) {
      if (v !== 0) toast("第一段起点必须是 0", true);
      render();
      return;
    }
    const pairs = segs.map((s) => [s.from, s.to]);
    if (isTo) {
      pairs[i][1] = v;
      if (i < pairs.length - 1) pairs[i + 1][0] = v;
      else state.T = v;
    } else {
      pairs[i][0] = v;
      pairs[i - 1][1] = v;
    }
    const bad = pairs.find(([a, b]) => MAP.toDeci(b) <= MAP.toDeci(a));
    if (bad) { toast(`「${MAP.fmtSec(bad[0])}-${MAP.fmtSec(bad[1])}」止点没大于起点，改动没落`, true); render(); return; }
    const TT = state.T != null ? state.T : pairs[pairs.length - 1][1];
    const r = MAP.parseLiangmv(MAP.serializeLiangmv(pairs, TT));
    for (const e of r.errors) if (!/时长.*不在/.test(e)) toast("时间线规则：" + e, true);
    const rebuilt = MAP.segmentsFromPairs(pairs, effSubs(), TT);
    rebuilt.forEach((s, k) => {
      const old = segs[k];
      if (old) { s.prompt = old.prompt; s.contrast = old.contrast; s.words = old.words; s.title = old.title; s.alias = old.alias; s.drive = old.drive; s.refs = old.refs; s.refsOff = old.refsOff; s.apiRefs = old.apiRefs; s.apiNote = old.apiNote; s.driveFrame = old.driveFrame; s.skeleton = old.skeleton; s.bgTier = old.bgTier; }
    });
    state.cur.segs = rebuilt;
    markDirty();
    render();
  }

  /* ---- liangmv 串 ---- */
  function renderTimelineBlock() {
    const wrap = el("div");
    wrap.appendChild(sec("03", `时间线 ${MAP.LIANGMV_HEAD}`, "贴给 ComfyUI 切音频节点"));
    const box = el("div", "panel");
    const str = MAP.serializeLiangmv(currentSegs(), state.T);
    box.appendChild(el("pre", "liangmv", str));
    const row = el("div", "row");
    row.appendChild(btn("btn-ghost btn-mini", "复制时间线", async () => {
      if (await copyText(str)) toast("已复制"); else toast("复制失败，请手动选中复制", true);
    }));
    const ta = document.createElement("textarea");
    ta.rows = 2;
    ta.placeholder = "在外部手改过时间线？粘回这里回填";
    ta.className = "grow timeline-ta";
    row.appendChild(ta);
    row.appendChild(btn("btn-ghost btn-mini", "回填切段", () => {
      const r = MAP.parseLiangmv(ta.value);
      if (r.errors.length) { toast("时间线不合法：" + r.errors.join("；"), true); return; }
      if (state.T != null && Math.abs(r.T - state.T) > 0.05 && !window.confirm(`时间线末点 ${MAP.fmtSec(r.T)}s ≠ T ${MAP.fmtSec(state.T)}s，以时间线为准？`)) return;
      state.T = r.T;
      const segs = currentSegs();
      state.cur.segs = MAP.segmentsFromPairs(r.pairs, effSubs(), r.T).map((s, k) => {
        const old = segs[k];
        if (old) { s.prompt = old.prompt; s.contrast = old.contrast; s.words = old.words; s.title = old.title; s.alias = old.alias; s.drive = old.drive; s.refs = old.refs; s.refsOff = old.refsOff; s.apiRefs = old.apiRefs; s.apiNote = old.apiNote; s.driveFrame = old.driveFrame; s.skeleton = old.skeleton; s.bgTier = old.bgTier; }
        return s;
      });
      markDirty();
      render();
    }));
    box.appendChild(row);
    wrap.appendChild(box);
    return wrap;
  }

  async function saveAll() {
    const cur = state.cur;
    cur.meta["总时长"] = state.T != null ? MAP.fmtSec(state.T) : "";
    // 截取区间落绝对秒（起 0 且止空＝整轨，不落行）
    cur.meta["截取起"] = trimA() > 0 ? MAP.fmtSec(trimA()) : "";
    cur.meta["截取止"] = state.trim.b != null ? MAP.fmtSec(state.trim.b) : "";
    await FS.writeText(state.token, workRel(cur.name, DATA.WORK_FILE), DATA.serializeWorkMeta(cur.meta));
    await FS.writeText(state.token, workRel(cur.name, DATA.SEG_FILE), DATA.serializeSegFile(currentSegs(), RENDER, isTransfer() ? curGroups() : null));
    state.dirty = false;
    touchRecent(state.proj); // 真写过盘＝项目最近编辑，回项目列表即置顶
    const scan = await DATA.scanWork(FS, RENDER, MAP, state.token, cur.name);
    state.cur = { name: cur.name, ...scan };
    toast("已保存 作品.md + 段.md");
    render();
  }

  /* ---- 出片设置 ---- */
  let wfSheetHost = null; // 工作流参数区容器（置顶/改值只重绘这里，不整页 render）
  function renderGenBlock() {
    const tr_ = isTransfer();
    const wrap = el("div");
    wrap.appendChild(sec(tr_ ? "03" : "04", "出片设置", "工作流 / 分组（参考图在每段段卡里设）"));
    const box = el("div", "panel");

    const backend = tr_ ? "comfy" : state.backend; // 动作迁移恒 comfy（驱动视频无 API 入参）
    const lock = el("div", "backend-lock");
    const p = el("p");
    if (tr_) {
      p.appendChild(el("b", null, "只走 ComfyUI。"));
      p.appendChild(document.createTextNode(
        "动作迁移要把本段驱动视频喂进工作流的视频槽（VHS_LoadVideo / LoadVideo / DT_MediaLoader）；"
        + "视频 API 后端既没有视频入参也没有音频入参，走 API 出的是「跟驱动动作无关」的片子。"
        + "提交前 motion 会先验工作流有没有视频槽，没有就拦下报错，不假装在迁移动作。"));
    } else if (backend === "api") {
      p.appendChild(el("b", null, "视频 API 走中转，无音频入参。"));
      p.appendChild(document.createTextNode(
        "视频 API 后端没有音频槽，出片不带原声、嘴不对口型——只适合先出画面、后期再配音的活儿。"
        + "要真对口型请切回「ComfyUI」（把本段音频切片喂进工作流音频槽）。"));
    } else {
      p.appendChild(el("b", null, "ComfyUI 走工作流，视频 API 走中转。"));
      p.appendChild(document.createTextNode(
        "对口型要把本段音频切片喂进工作流的音频槽（LoadAudio / DT_MediaLoader）；"
        + "视频 API 后端没有音频入参，切到「视频 API」只会出「画面在动、嘴不对」的片子。"
        + "提交前 motion 会先验工作流有没有音频槽，没有就拦下报错，不假装在对口型。"));
    }
    lock.appendChild(p);
    box.appendChild(lock);

    // 后端切换（仅对口型；动作迁移无 API 分支不显）。切换即 render 重建，无跨行搬移。
    if (!tr_) {
      const backRow = el("div", "gen-backrow");
      backRow.appendChild(el("span", "field-label", "出片后端"));
      backRow.appendChild(btn("btn-ghost gen-back" + (backend === "api" ? " is-active" : ""), "视频 API", () => {
        state.backend = "api"; persistBackend(); render();
      }, "视频 API 无音频入参，出片不带原声、嘴不对口型"));
      backRow.appendChild(btn("btn-ghost gen-back" + (backend === "comfy" ? " is-active" : ""), "ComfyUI", () => {
        state.backend = "comfy"; persistBackend(); render();
      }, "走 ComfyUI 工作流，可喂音频切片真对口型"));
      box.appendChild(backRow);
    }

    // 共享操作钮（生成/全勾/全不勾）：挂到当前显隐行，别两处各建（事件/文案分叉）
    const genBtn = btn("btn-primary", state.abort ? "停止生成" : "生成已勾段（串行）", () => {
      if (state.abort) { state.abort.abort(); toast("正在停止…"); return; }
      batchGen().catch((e) => { if (e && e.name !== "AbortError") toast(errText(e), true); });
    });
    const ops = [genBtn,
      btn("btn-ghost btn-mini", "全勾", () => { state.pick = new Set(currentSegs().map((s) => s.id)); render(); }),
      btn("btn-ghost btn-mini", "全不勾", () => { state.pick = new Set(); render(); })];

    // ComfyUI 行：工作流下拉＋参数（api 后端隐藏）
    const fields = el("div", "fields" + (backend === "comfy" ? "" : " is-hidden"));
    const wfF = el("div", "field");
    const wfLabel = el("label", null, "视频工作流（模板置顶）");
    wfLabel.title = "原始＝画布 ComfyUI 设置里勾选过的工作流";
    wfF.appendChild(wfLabel);
    const SEL = window.__MS_WF_SELECT__;
    const wfSel = document.createElement("select");
    wfSel.className = "wf-sel";
    const ph = el("option", null, state.wfList.length || state.wfTpls.length ? "（选工作流）" : "（画布里没勾选任何出视频的工作流）");
    ph.value = "";
    wfSel.appendChild(ph);
    // 列表数据（video 类模板过滤/已选补显）唯一在公共层；没载上＝只列原始保底
    const items = SEL
      ? SEL.buildItems({ kind: "video", templates: state.wfTpls, raws: state.wfList, saved: state.wfSel, savedFirst: false, keepBare: true })
      : state.wfList.map((w) => ({ value: w.path, label: w.name, title: w.path, group: "原始工作流", badge: "" }));
    let ogCur = null;
    items.forEach((it) => {
      if (!ogCur || ogCur.label !== it.group) { ogCur = document.createElement("optgroup"); ogCur.label = it.group; wfSel.appendChild(ogCur); }
      const o = el("option", null, it.label); o.value = it.value; o.title = it.title || "";
      ogCur.appendChild(o);
    });
    wfSel.value = state.wfSel;
    // 选项已失效（模板删/取消勾选；门禁＝数据载成才判）→ 回落未选
    if (SEL && state.wfSel && SEL.isInvalid(state.wfSel, { templates: state.wfTpls, tplLoaded: state.tplsLoaded, rawPaths: new Set(state.wfList.map((w) => w.path)), rawLoaded: state.wfList.length > 0 })) {
      applyWfSel(""); wfSel.value = "";
    } else if (wfSel.value !== state.wfSel) { applyWfSel(""); wfSel.value = ""; }
    wfSel.addEventListener("change", async () => {
      applyWfSel(wfSel.value);
      try { localStorage.setItem(LS.wf, state.wfSel); } catch (_) {}
      try {
        state.offGroups = state.wf ? await resolveOffGroups(state.wf) : [];
        if (state.wfTpl) await materializeTplSel(state.wfTpl); // 切流即按模板 def 重播种（用户旧覆写作废）
      } catch (e) { toast(errText(e), true); state.offGroups = []; }
      await loadWfFields();
      render();
    });
    wfF.appendChild(wfSel);
    const wfPair = el("div", "gen-actions");
    wfPair.appendChild(wfF);
    fields.appendChild(wfPair);
    // 工作流参数常驻可点（未选流时弹层内自提示「先选工作流」）
    wfPair.appendChild(btn("btn-ghost btn-mini", "工作流参数…", openWfModal, "分组开关 / 常用参数置顶 / 参数覆写（图片工坊同款）"));
    box.appendChild(fields);

    // 视频 API 行：中转 + 模型 + 分辨率 + 比例 + 时长（仅对口型且 api 后端；无音频入参）
    let apiRow = null;
    if (!tr_) {
      apiRow = el("div", "fields" + (backend === "api" ? "" : " is-hidden"));
      const transits = (VID && VID.videoTransits) ? VID.videoTransits() : [];
      if (!transits.some((t) => t.id === state.apiTransit)) {
        const act = transits.find((t) => t.active);
        state.apiTransit = act ? act.id : (transits[0] ? transits[0].id : "");
      }
      const curT = transits.find((t) => t.id === state.apiTransit);
      const mdList = (curT && curT.models) || [];
      if (!mdList.includes(state.apiModel)) state.apiModel = (VID && VID.transitDefaultModel ? VID.transitDefaultModel(state.apiTransit) : "") || mdList[0] || "";
      const segBtns = (opts, get, set) => {
        const w = el("div", "seg-btns");
        for (const [val, text] of opts) {
          w.appendChild(btn("btn-ghost btn-mini gen-back" + (get() === val ? " is-active" : ""), text, () => { set(val); render(); }));
        }
        return w;
      };
      const trF = el("div", "field");
      trF.appendChild(el("label", null, "视频 API 中转"));
      const trSel = document.createElement("select");
      if (!transits.length) { trSel.appendChild(el("option", null, "（未配置视频 API，去 设置→视频API来源设置）")); trSel.disabled = true; }
      else transits.forEach((t) => { const o = el("option", null, t.label + (t.active ? "（启用中）" : "")); o.value = t.id; if (t.id === state.apiTransit) o.selected = true; trSel.appendChild(o); });
      trSel.addEventListener("change", () => { state.apiTransit = trSel.value; persistApi(); render(); });
      trF.appendChild(trSel);
      const mdF = el("div", "field");
      mdF.appendChild(el("label", null, "模型"));
      const mdSel = document.createElement("select");
      if (!mdList.length) { mdSel.appendChild(el("option", null, "（该中转没勾选视频模型）")); mdSel.disabled = true; }
      else mdList.forEach((m) => { const o = el("option", null, m); o.value = m; if (m === state.apiModel) o.selected = true; mdSel.appendChild(o); });
      mdSel.addEventListener("change", () => { state.apiModel = mdSel.value; persistApi(); });
      mdF.appendChild(mdSel);
      apiRow.append(trF, mdF);
      const resF = el("div", "field");
      resF.appendChild(el("label", null, "分辨率"));
      resF.appendChild(segBtns([["480P", "480P"], ["720P", "720P"], ["1080P", "1080P"], ["4K", "4K"]], () => state.apiResolution, (v) => { state.apiResolution = v; persistApiParams(); }));
      const ratioF = el("div", "field");
      ratioF.appendChild(el("label", null, "比例"));
      ratioF.appendChild(segBtns([["", "16:9"], ["9:16", "9:16"], ["1:1", "1:1"], ["3:4", "3:4"], ["4:3", "4:3"], ["21:9", "21:9"]], () => state.apiRatio, (v) => { state.apiRatio = v; persistApiParams(); }));
      const durF = el("div", "field");
      durF.appendChild(el("label", null, "时长"));
      durF.appendChild(segBtns([["", "跟本段"], ["3", "3s"], ["5", "5s"], ["6", "6s"], ["8", "8s"], ["10", "10s"], ["12", "12s"], ["15", "15s"]], () => state.apiDuration, (v) => { state.apiDuration = v; persistApiParams(); }));
      apiRow.append(resF, ratioF, durF);
      box.appendChild(apiRow);
      if (backend === "api") ops.forEach((b) => apiRow.appendChild(b)); // 操作钮只挂当前显隐行（同 story moveActions）
    }
    if (tr_ || backend === "comfy") ops.forEach((b) => wfPair.appendChild(b));

    // 提示词骨架＋背景档独立一行（与操作行分开，不再被工作流栏挤到同行）
    const fields2 = el("div", "fields");
    const skF = el("div", "field");
    skF.appendChild(el("label", null, "提示词骨架（可选，配合「骨架出词」）"));
    const skSel = document.createElement("select");
    skSel.appendChild(el("option", null, "（不用骨架，素材包自己出词）"));
    for (const t of skelTemplates()) {
      const o = el("option", null, skelLabel(t) + (t.builtin ? "" : "（自定义）"));
      o.value = t.id;
      if (t.id === state.skeletonId) o.selected = true;
      skSel.appendChild(o);
    }
    // 旧存档可能选过现已被过滤的内置（如 H3 分镜骨架）：回退「不用骨架」，防下拉显示与实际 system 脱节
    if (state.skeletonId && ![...skSel.options].some((o) => o.value === state.skeletonId)) {
      state.skeletonId = "";
      skSel.value = "";
      try { localStorage.setItem(LS.skeleton, ""); } catch (_) {}
    }
    skSel.addEventListener("change", () => {
      state.skeletonId = skSel.value;
      try { localStorage.setItem(LS.skeleton, skSel.value); } catch (_) {}
      render(); // 背景档下拉显隐跟骨架走，立刻重算
    });
    skF.appendChild(skSel);
    // 文本 API 提示：骨架出词实际调哪家/哪个模型（GEN.previewConfig 同导演台口径，不抛错）
    if (GEN && typeof GEN.previewConfig === "function") {
      const pc = GEN.previewConfig();
      const bit = pc.ready
        ? `文本 API：${pc.name}${pc.model ? " · " + pc.model : " · 用该配置默认模型"}`
        : `文本 API 未就绪：${pc.name || "—"}（缺 ${pc.missing.join("、")}，去 设置→API设置）`;
      skF.appendChild(el("span", "hint" + (pc.ready ? "" : " warn"), bit));
    }
    // 骨架＋背景档绑成一组（同属第二行，背景档不单独掉行）
    const skPair = el("div", "field-pair");
    skPair.appendChild(skF);
    fields2.appendChild(skPair);
    // 动作迁移专属：背景档下拉（决定骨架 {{BG_TIER}} 注入哪一档 <Subject 2>）。
    // 只在选中骨架真含占位符时显——没选骨架时它是死的，摆出来会被当成「没选却被固定」
    const skTplText = state.skeletonId && GEN ? (GEN.templateById(state.skeletonId) || {}).content || "" : "";
    if (isTransfer() && skTplText.includes("{{BG_TIER}}")) {
      const btF = el("div", "field");
      btF.appendChild(el("label", null, "背景档（相似度＝100−档号）"));
      const btSel = document.createElement("select");
      for (const [k, v] of Object.entries(BG_TIERS)) {
        const o = el("option", null, v.label);
        o.value = k;
        if (k === state.bgTier) o.selected = true;
        btSel.appendChild(o);
      }
      btSel.title = "换人复原时背景改多狠：B00 逐帧照抄（正文不写百分比）→ B100 全新场景。只替换 <Subject 2> 一块。";
      btSel.addEventListener("change", () => {
        state.bgTier = BG_TIERS[btSel.value] ? btSel.value : BG_TIER_DEFAULT;
        try { localStorage.setItem(LS.bgtier, state.bgTier); } catch (_) {}
      });
      btF.appendChild(btSel);
      skPair.appendChild(btF);
    }
    box.appendChild(fields2);

    const pickHint = el("div", "row");
    if (state.wfErr) pickHint.appendChild(el("span", "err wf-err", "读工作流参数失败：" + state.wfErr));
    if (state.wf && state.offGroups.length) pickHint.appendChild(el("span", "hint", `已关 ${state.offGroups.length} 组；`));
    pickHint.appendChild(el("span", "hint", "已勾 " + state.pick.size + "/" + currentSegs().length + " 段；一段一段跑，单段失败不拦后面的。"));
    box.appendChild(pickHint);

    wrap.appendChild(box);
    return wrap;
  }

  function persistOff() {
    try {
      const store = JSON.parse(localStorage.getItem(LS.off) || "{}");
      store[state.wf] = state.offGroups;
      localStorage.setItem(LS.off, JSON.stringify(store));
    } catch (_) { /* 存不上不拦生成 */ }
  }
  function persistEdits() {
    try {
      const store = JSON.parse(localStorage.getItem(LS.params) || "{}");
      store[state.wf] = state.wfEdits;
      localStorage.setItem(LS.params, JSON.stringify(store));
    } catch (_) {}
  }
  // 带分组工作流必须先按文件旁路态播种再存，否则空 offGroups convert ≠ 文件原样（docs/story.md 的坑）
  async function resolveOffGroups(path) {
    if (!path) return [];
    let store = {};
    try { store = JSON.parse(localStorage.getItem(LS.off) || "{}"); } catch (_) {}
    if (!Array.isArray(store[path])) {
      let seed = [];
      try { seed = (await IMG.comfyWorkflowGroups(path)).seed; }
      catch (e) { throw new Error(`读取工作流分组失败，无法安全生成：${e.message || e}`); }
      store[path] = seed;
      try { localStorage.setItem(LS.off, JSON.stringify(store)); } catch (_) {}
    }
    return store[path];
  }
  /* 选入模板那一刻物化：白名单组按模板 def 写进本 path 桶（非白名单组听文件旁路态），旧覆写作废；
     auth 同理（模板设了才覆盖）。读不到分组时保持 resolveOffGroups 结果，不拦选择。 */
  async function materializeTplSel(hit) {
    if (!state.wf || !hit) return;
    const T = window.__MS_WF_TPL__;
    try {
      const g = await IMG.comfyWorkflowGroups(state.wf);
      state.offGroups = T.seedOff(hit.mode, g.groups || [], g.seed);
      persistOff();
    } catch (_) { /* 保持现值 */ }
    const a = T.authDef(hit.mode);
    if (a != null) {
      state.auth = a;
      try { localStorage.setItem(LS.auth, a ? "1" : "0"); } catch (_) {}
    }
  }
  /* ---- 工作流虚拟模板选择（data/wf-templates.json，templates 页维护）----
     token＝`tpl:<id>@<n>` 或裸 path；state.wf 恒为解析后的真实 path，
     offGroups/wfparams/pins 按真实 path 分桶不变 → 天然「按模式记忆参数」。 */
  function applyWfSel(token) {
    const SEL = window.__MS_WF_SELECT__;
    // 失效判定唯一口径：tpl＝表载成才判删（不比对勾选清单），裸 path＝列表确实拿到才判（ComfyUI 没就绪别抹选择）
    if (SEL && token) {
      if (SEL.isInvalid(token, { templates: state.wfTpls, tplLoaded: state.tplsLoaded, rawPaths: new Set(state.wfList.map((w) => w.path)), rawLoaded: state.wfList.length > 0 })) token = "";
    } else if (!SEL && token) { // 公共层没载上＝旧保底口径
      const hit0 = IMG.wfTplResolve(state.wfTpls, token);
      if (token.startsWith("tpl:") ? (!hit0 && state.tplsLoaded) : (state.wfList.length && !state.wfList.some((w) => w.path === token))) token = "";
    }
    const r = SEL ? SEL.resolveSelection(token, state.wfTpls) : { hit: IMG ? IMG.wfTplResolve(state.wfTpls, token) : null, path: token, auth: null };
    state.wfSel = token;
    state.wfTpl = r.hit;
    state.wf = r.hit ? r.hit.path : token;
    state.wfMissing = [];
  }

  // silent＝开作品自动取参不弹 toast（只落 wfErr 在出片区内联显示；用户手动切工作流才弹）
  async function loadWfFields({ silent = false } = {}) {
    if (!state.wf || !IMG) { state.wfFields = []; state.groups = []; state.wfErr = ""; return; }
    try {
      const gm = await IMG.comfyWorkflowGroups(state.wf);
      // 模板命中＝活口径：白名单组听本页记录，未勾组回落文件旁路态（旧脏记录自动接管）
      if (state.wfTpl && window.__MS_WF_TPL__) {
        state.offGroups = window.__MS_WF_TPL__.effectiveOff(state.wfTpl.mode, gm.groups || [], gm.seed, state.offGroups);
        persistOff();
      }
      const fsList = await IMG.comfyWorkflowFields(state.wf, state.offGroups);
      // 白名单收窄（配了才显示）：fields 空＝一项不露；被关的组会连带隐藏其参数，missing 提示别当配置错
      const filt = state.wfTpl ? IMG.wfTplFilterFields(fsList, state.wfTpl.mode.fields) : { list: fsList, missing: [] };
      state.wfFields = filt.list; // 不截断：常用置顶解决「参数太多翻不动」，截断会让被截项无法覆写
      state.wfMissing = filt.missing;
      state.groups = gm.groups;
      state.wfSeed = Array.isArray(gm.seed) ? gm.seed : [];
      state.wfErr = "";
      let store = {};
      try { store = JSON.parse(localStorage.getItem(LS.params) || "{}"); } catch (_) {}
      state.wfEdits = store[state.wf] && typeof store[state.wf] === "object" ? store[state.wf] : {};
    } catch (e) {
      state.wfFields = [];
      state.groups = [];
      state.wfErr = errText(e);
      if (!silent) toast("读工作流参数失败：" + state.wfErr, true);
    }
  }

  /* ---- 工作流参数弹层（图片工坊 #paramsModal 同款）：分组胶囊+重置 / 以传入素材为准 /
     ☆常用置顶（motion:wf-pins 按工作流共享）+ ◀▶ 排序 / 常用+全部双折叠 / 空值=删覆写回落原值 ---- */
  function wfPins() {
    try {
      const o = JSON.parse(localStorage.getItem(LS.pins) || "{}");
      const list = o && o[state.wf];
      return Array.isArray(list) ? list.filter((id) => state.wfFields.some((f) => f.id === id)) : [];
    } catch (_) { return []; }
  }
  function setWfPins(ids) {
    try {
      const o = JSON.parse(localStorage.getItem(LS.pins) || "{}");
      o[state.wf] = ids;
      localStorage.setItem(LS.pins, JSON.stringify(o));
    } catch (_) {}
  }
  let pinsWasOpen = true;  // 常用区折叠态（置顶动作强制展开一次）
  let allWasOpen = false;  // 全部参数默认折叠
  let wfLoadSeq = 0;       // 分组开关重取序号（连点只落最后一次结果）
  async function openWfModal() {
    wfModal.hidden = false;
    // 模板页可能在本页内存态之后改过关组记录（storage 事件漏接时）→ 开弹层先对账再重取
    if (state.wf) {
      let rec = null;
      try { rec = JSON.parse(localStorage.getItem(LS.off) || "{}")[state.wf]; } catch (_) {}
      if (Array.isArray(rec) && JSON.stringify(rec) !== JSON.stringify(state.offGroups)) {
        state.offGroups = rec;
        await loadWfFields();
      }
    }
    paintWfSheet();
  }
  function closeWfModal() { wfModal.hidden = true; }
  // 纯重绘（不重取字段）：置顶/改值/调序只走这里；分组开关改字段集才走 reloadWfSheet
  function paintWfSheet() {
    const host = wfBody;
    host.replaceChildren();
    if (!state.wf) { host.appendChild(el("span", "hint", "先选工作流。")); return; }
    if (state.wfErr) { host.appendChild(el("span", "err", "参数读取失败：" + state.wfErr)); return; }
    if (state.wfTpl) {
      const hit = state.wfTpl;
      const trow = el("div", "row");
      trow.appendChild(el("span", "hint", `模板「${hit.tpl.name}」`));
      const mSel = document.createElement("select");
      mSel.className = "wp-input";
      hit.tpl.modes.forEach((m, i) => {
        const o = el("option", null, m.label || `模式${i + 1}`);
        o.value = String(i);
        mSel.appendChild(o);
      });
      mSel.value = String(hit.modeIdx);
      mSel.addEventListener("change", async () => {
        applyWfSel(IMG.wfTplToken(hit.tpl.id, Number(mSel.value)));
        try { localStorage.setItem(LS.wf, state.wfSel); } catch (_) {}
        try { state.offGroups = await resolveOffGroups(state.wf); } // 切模式必重播种（各文件自带旁路态不同）
        catch (e) { toast(errText(e), true); state.offGroups = []; }
        await materializeTplSel(state.wfTpl); // 新模式的分组 def 生效
        await loadWfFields();
        paintWfSheet();
      });
      trow.appendChild(mSel);
      trow.appendChild(btn("btn-ghost btn-mini", "编辑本模板", () => {
        window.open(`../templates/index.html?tpl=${encodeURIComponent(hit.tpl.id)}&wf=${encodeURIComponent(state.wf)}`, "_blank");
      }, "打开工作流模板配置页（白名单/模式）"));
      host.appendChild(trow);
      if (state.wfMissing.length) {
        host.appendChild(el("p", "hint", `白名单里 ${state.wfMissing.length} 项当前不可见：${state.wfMissing.join("、")}（多为所在分组已关闭或工作流已改）`));
      }
    }
    const visGroups = state.wfTpl ? (window.__MS_WF_TPL__ || {}).visibleGroups?.(state.wfTpl.mode, state.groups) || state.groups : state.groups;
    if (visGroups.length) {
      const row = el("div", "wf-groups");
      row.appendChild(el("span", "hint", state.wfTpl && state.groups.some((g) => !visGroups.includes(g))
        ? "分组开关（模板白名单只显示勾选项；未显示的组按工作流文件原样）"
        : "分组开关（关掉的组不参与生成）"));
      const pills = el("div", "row");
      // 胶囊先翻面再重取字段集（读盘慢时也不显「点了没反应」）；seq＝连点只落最后一次结果
      const afterOff = async () => {
        paintWfSheet();
        const seq = ++wfLoadSeq;
        await loadWfFields();
        if (seq === wfLoadSeq) paintWfSheet();
      };
      for (const g of visGroups) {
        const on = !state.offGroups.includes(g);
        const b = btn("chip" + (on ? " is-on" : ""), (on ? "启用 " : "关闭 ") + g, async () => {
          state.offGroups = on ? [...state.offGroups, g] : state.offGroups.filter((x) => x !== g);
          persistOff();
          await afterOff();
        }, on ? "点击关闭该分组（组内节点本次生成不执行）" : "点击重新启用该分组");
        pills.appendChild(b);
      }
      pills.appendChild(btn("chip", "重置", async () => { // 回到工作流文件自带旁路态（story「删记录重播种」同口径）；模板命中＝回模板 def
        state.offGroups = state.wfTpl ? (window.__MS_WF_TPL__ || {}).seedOff(state.wfTpl.mode, state.groups, state.wfSeed) : state.wfSeed.slice();
        persistOff();
        await afterOff();
      }, state.wfTpl ? "恢复模板默认 + 工作流文件自带态" : "恢复该工作流文件自带的分组启用/旁路状态"));
      row.appendChild(pills);
      host.appendChild(row);
    }
    // 素材为准行（配了才显示）：模板命中且未收进（auth 缺省）＝不显，生成沿用本页现值；裸工作流照旧
    if (!state.wfTpl || (window.__MS_WF_TPL__ || {}).authDef(state.wfTpl.mode) != null) {
      const auth = el("label", "hint");
      auth.style.cssText = "display:inline-flex;align-items:center;gap:6px;cursor:pointer;width:fit-content";
      auth.title = "开：清掉工作流自带的多余图片/音频/视频节点与烧死的文本模板，只认本次实际传入的参考图/切片。关：完全按工作流原样生成。";
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.checked = state.auth;
      chk.addEventListener("change", () => {
        state.auth = chk.checked;
        try { localStorage.setItem(LS.auth, state.auth ? "1" : "0"); } catch (_) {}
      });
      auth.append(chk, el("b", null, "以传入素材为准"), el("span", null, "清理工作流自带媒体/文本模板"));
      host.appendChild(auth);
    }
    if (!state.wfFields.length) {
      host.appendChild(el("span", "hint", state.wfTpl ? "模板参数白名单未选项：面板不露参数，生成按工作流原值（去模板页 ☆ 收进要改的项）" : (state.offGroups.length ? `已关 ${state.offGroups.length} 组` : "该工作流没有可覆写的参数")));
      return;
    }
    host.appendChild(el("div", "hint", `共 ${state.wfFields.length} 项（清空即工作流原值）` + (state.offGroups.length ? `，已关 ${state.offGroups.length} 组` : "")));
    const commit = (f, val) => { // 空值＝删覆写回落工作流原值（工坊/导演台 setVal 同口径）
      state.wfEdits[f.nodeId] = { ...(state.wfEdits[f.nodeId] || {}) };
      if (val === "" || val == null) delete state.wfEdits[f.nodeId][f.key];
      else state.wfEdits[f.nodeId][f.key] = val;
      if (!Object.keys(state.wfEdits[f.nodeId]).length) delete state.wfEdits[f.nodeId];
      persistEdits();
    };
    const savedVal = (f) => (state.wfEdits[f.nodeId] && f.key in state.wfEdits[f.nodeId] ? state.wfEdits[f.nodeId][f.key] : f.value);
    function control(f) {
      const box = el("div", "wp-param");
      const v = savedVal(f);
      if (f.kind === "combo" && f.options) {
        const sel = el("select", "wp-input");
        f.options.forEach((o) => { const op = el("option"); op.value = String(o); op.textContent = String(o); sel.appendChild(op); });
        sel.value = String(v);
        sel.addEventListener("change", () => commit(f, sel.value));
        box.appendChild(sel);
      } else if (f.kind === "range") {
        const rng = el("input", "wp-rng"); rng.type = "range";
        const num = el("input", "wp-input wp-num"); num.type = "number"; num.step = "any";
        if (f.min != null) { rng.min = String(f.min); num.min = String(f.min); }
        if (f.max != null) { rng.max = String(f.max); num.max = String(f.max); }
        if (f.step != null) rng.step = String(f.step);
        rng.value = String(v); num.value = String(v);
        rng.addEventListener("input", () => { num.value = rng.value; });
        rng.addEventListener("change", () => commit(f, Number(rng.value)));
        num.addEventListener("change", () => commit(f, num.value === "" ? "" : Number(num.value)));
        box.append(rng, num);
      } else if (f.kind === "bool") {
        const c2 = document.createElement("input"); c2.type = "checkbox"; c2.className = "wp-check"; c2.checked = !!v;
        c2.addEventListener("change", () => commit(f, c2.checked));
        box.appendChild(c2);
      } else if (f.kind === "text") {
        const inp = el("input", "wp-input"); inp.type = "text"; inp.value = String(v ?? "");
        inp.addEventListener("change", () => commit(f, inp.value === "" ? "" : inp.value));
        box.appendChild(inp);
      } else {
        const num = el("input", "wp-input"); num.type = "number"; num.step = "any";
        if (f.min != null) num.min = String(f.min);
        if (f.max != null) num.max = String(f.max);
        num.value = v == null ? "" : String(v);
        num.addEventListener("change", () => commit(f, num.value === "" ? "" : Number(num.value)));
        box.appendChild(num);
        if (f.seed) {
          const rnd = el("button", "wp-rand", "随机");
          rnd.type = "button";
          rnd.addEventListener("click", () => {
            const nv = Math.floor(Math.random() * 2 ** 31);
            const inp2 = box.querySelector("input"); if (inp2) inp2.value = String(nv);
            commit(f, nv);
          });
          box.appendChild(rnd);
        }
      }
      return box;
    }
    const ids = wfPins();
    const pinBtn = (f) => {
      const on = ids.includes(f.id);
      const b = el("button", "wp-pin" + (on ? " is-on" : ""));
      b.type = "button";
      b.append(el("span", null, on ? "★" : "☆"), el("span", null, on ? "已常用" : "设为常用"));
      b.title = on ? "从常用参数移除" : "置顶到常用参数";
      b.addEventListener("click", () => {
        const list = wfPins();
        const i = list.indexOf(f.id);
        if (i >= 0) list.splice(i, 1); else { list.push(f.id); pinsWasOpen = true; } // 新置顶自动展开常用区
        setWfPins(list);
        paintWfSheet();
      });
      return b;
    };
    const moveBtns = (f, i, n) => {
      const mk = (t, d) => {
        const b = el("button", "wp-move", t);
        b.type = "button"; b.disabled = d; b.title = t === "◀" ? "前移" : "后移";
        b.addEventListener("click", () => {
          const list = wfPins();
          const x = list.indexOf(f.id), y = x + (t === "◀" ? -1 : 1);
          if (x < 0 || y < 0 || y >= list.length) return;
          list.splice(y, 0, list.splice(x, 1)[0]);
          setWfPins(list);
          paintWfSheet();
        });
        return b;
      };
      return [mk("◀", i <= 0), mk("▶", i >= n - 1)];
    };
    const cell = (f, extra) => {
      const c = el("div", "wp-cell");
      const cap = el("div", "wp-cap");
      cap.appendChild(el("span", "wp-label", f.label || f.key)); // 组名/字段名来自文件＝不可信，textContent
      if (isTransfer() && /秒/.test(String(f.label || ""))) {
        const mk = el("span", "wp-segmark", "段卡定");
        mk.title = "动作迁移：出片时长以段卡（驱动视频/手改秒数）为准，本项会被自动覆盖";
        cap.appendChild(mk);
      }
      const act = el("span", "wp-cap-act");
      if (extra) extra.forEach((x) => act.appendChild(x));
      act.appendChild(pinBtn(f));
      cap.appendChild(act);
      c.append(cap, control(f));
      return c;
    };
    const pinned = ids.map((id) => state.wfFields.find((f) => f.id === id)).filter(Boolean);
    if (pinned.length) {
      const dg = el("details", "wp-pins");
      dg.appendChild(el("summary", null, `常用参数（${pinned.length}）`));
      const r = el("div", "wp-row wp-row--pins");
      pinned.forEach((f, i) => r.appendChild(cell(f, moveBtns(f, i, pinned.length))));
      dg.appendChild(r);
      dg.open = pinsWasOpen;
      dg.addEventListener("toggle", () => { pinsWasOpen = dg.open; });
      host.appendChild(dg);
    } else {
      host.appendChild(el("div", "hint", "在「全部参数」点 ☆，把常用参数置顶到这里。"));
    }
    const det = el("details", "wp-all");
    det.appendChild(el("summary", null, `全部参数（${state.wfFields.length}）`));
    const grid = el("div", "wp-row");
    state.wfFields.forEach((f) => grid.appendChild(cell(f, null)));
    det.appendChild(grid);
    det.open = allWasOpen;
    det.addEventListener("toggle", () => { allWasOpen = det.open; });
    host.appendChild(det);
  }
  const wfCloseBtn = document.getElementById("wfClose");
  const wfClearBtn = document.getElementById("wfClear");
  // 跨页即时同步：模板页点分组开关/「以传入素材为准」写共享键时触发本页 storage 事件（写入方自身不触发）
  // → 按新记录重取字段。否则两边各揣一份内存态，会出现「数字人 103 项、模板页 101 项」这种对不上。
  window.addEventListener("storage", async (e) => {
    if (e.key === LS.auth) { state.auth = e.newValue !== "0"; if (!wfModal.hidden) paintWfSheet(); return; }
    if (e.key !== LS.off || !state.wf) return;
    let store = {};
    try { store = JSON.parse(e.newValue || "{}"); } catch (_) { return; }
    const off = Array.isArray(store[state.wf]) ? store[state.wf] : null;
    if (!off || JSON.stringify(off) === JSON.stringify(state.offGroups)) return;
    state.offGroups = off;
    await loadWfFields();
    if (!wfModal.hidden) paintWfSheet();
  });
  if (wfCloseBtn) wfCloseBtn.addEventListener("click", closeWfModal);
  if (wfClearBtn) wfClearBtn.addEventListener("click", () => { // 只回参数默认，分组开关不动（工坊 paramsClear 同口径）
    state.wfEdits = {};
    persistEdits();
    paintWfSheet();
    toast("已清除本工作流参数覆写");
  });
  wfModal.addEventListener("click", (e) => { if (e.target === wfModal) closeWfModal(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !wfModal.hidden) closeWfModal(); });

  /* ---- 段卡 ---- */
  function renderSegCard(seg) {
    const cur = state.cur;
    const tr_ = isTransfer();
    const st = DATA.deriveSegState(seg, cur, segOpts());
    const card = el("div", "seg-card");
    if (state.focus === seg.id) card.classList.add("is-focused");
    const head = el("div", "seg-head");
    head.appendChild(el("span", "badge st-" + st, st));
    const idSpan = el("span", "seg-id is-focus", seg.id);
    idSpan.title = "在右栏预览这一段";
    idSpan.addEventListener("click", (e) => { e.stopPropagation(); state.focus = seg.id; render(); });
    head.appendChild(idSpan);
    const t = el("span", "seg-title");
    t.appendChild(document.createTextNode(seg.title || `第 ${seg.index || 1} 段`));
    if (seg.noLyrics) {
      t.appendChild(document.createTextNode(" "));
      t.appendChild(el("span", "badge kind-" + seg.kind, seg.kind === "silent" ? "间奏，不对嘴" : "无词，不对嘴"));
    }
    head.appendChild(t);
    // 别名小框（紧跟「第 N 段」标题后，≤10 字）：独立字段 seg.alias，落 段.md「- 别名：」，标题不动
    const alias = document.createElement("input");
    alias.type = "text";
    alias.className = "seg-alias";
    alias.maxLength = 10;
    alias.value = seg.alias || "";
    alias.placeholder = "别名";
    alias.title = "本段别名（≤10 字，写进段.md；预览/任务名用它，「第 N 段」标题不变）";
    alias.addEventListener("click", (e) => e.stopPropagation());
    alias.addEventListener("input", () => { if (alias.value.length > 10) alias.value = alias.value.slice(0, 10); seg.alias = alias.value; markDirty(); scheduleFlushSegs(); });
    alias.addEventListener("blur", () => { seg.alias = alias.value.trim(); alias.value = seg.alias; clearTimeout(segFlushTimer); flushSegs(); });
    alias.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); alias.blur(); } });
    head.appendChild(alias);
    head.appendChild(el("span", "seg-grow"));
    const defSec = MAP.roundSec(seg.to - seg.from);
    if (tr_) {
      // 动作迁移：段头时长可改——默认＝驱动视频长，改过＝提交时写进工作流秒数字段（seg.sec）
      head.appendChild(el("span", "seg-time", `${MAP.fmtSec(seg.from)}–${MAP.fmtSec(seg.to)}s`));
      // 时长＝单个边框控件（标签+数值+单位同框），↺ 独立在外
      const secWrap = el("span", "seg-secwrap");
      secWrap.appendChild(el("span", "seg-sec-label", "时长"));
      const secIn = document.createElement("input");
      secIn.type = "number";
      secIn.className = "seg-sec";
      secIn.step = "0.1";
      secIn.min = "0";
      secIn.value = String(MAP.fmtSec(seg.sec != null ? seg.sec : defSec));
      secIn.title = `出片时长（秒）：默认＝本段驱动视频 ${MAP.fmtSec(defSec)}s；改小＝提交时写进工作流秒数字段，成片按这个秒数出`;
      secIn.addEventListener("click", (e) => e.stopPropagation());
      secIn.addEventListener("change", () => {
        const v = Number(String(secIn.value).trim());
        if (!Number.isFinite(v) || v <= 0) { toast("出片秒数得是正数", true); secIn.value = String(MAP.fmtSec(seg.sec != null ? seg.sec : defSec)); return; }
        const s = MAP.roundSec(v);
        seg.sec = s === defSec ? null : s; // 改回驱动长＝清覆写，换驱动后自动跟新长
        if (s > defSec + 1e-9) toast(`出片 ${MAP.fmtSec(s)}s 超出驱动 ${MAP.fmtSec(defSec)}s——工作流一般做不了延长，多半按驱动截断`, true);
        markDirty();
        flushSegs();
      });
      secWrap.appendChild(secIn);
      secWrap.appendChild(el("span", "seg-sec-unit", "s"));
      head.appendChild(secWrap);
      if (seg.sec != null) {
        head.appendChild(btn("btn-ghost btn-mini", "↺", (e) => {
          e.stopPropagation();
          seg.sec = null;
          markDirty(); render(); flushSegs();
          toast(`${seg.id} 时长已恢复＝驱动 ${MAP.fmtSec(defSec)}s`);
        }, `恢复驱动默认 ${MAP.fmtSec(defSec)}s（清掉手改的出片秒数）`));
      }
    } else {
      head.appendChild(el("span", "seg-time", `${MAP.fmtSec(seg.from)}–${MAP.fmtSec(seg.to)}s · ${MAP.fmtSec(defSec)}s`));
    }
    const check = el("input");
    check.type = "checkbox";
    check.checked = state.pick.has(seg.id);
    check.title = "勾上＝批量生成候选";
    check.addEventListener("click", (e) => e.stopPropagation());
    check.addEventListener("change", () => { if (check.checked) state.pick.add(seg.id); else state.pick.delete(seg.id); });
    head.appendChild(check);
    const caret = icon("s-icon-caret");
    if (state.open.has(seg.id)) caret.classList.add("is-open");
    head.appendChild(caret);
    head.addEventListener("click", () => {
      if (state.open.has(seg.id)) state.open.delete(seg.id); else state.open.add(seg.id);
      render();
    });
    card.appendChild(head);

    const note = state.notes2[seg.id];
    if (note) card.appendChild(el("p", "gen-note " + note.cls, note.text));
    if (!state.open.has(seg.id)) return card;

    const b = el("div", "seg-body");

    // 左列：编辑
    const left = el("div");
    const pw = el("div", "field");
    pw.appendChild(el("label", null, tr_ ? "提示词正文（复制素材包去出词，或直接粘/改）" : "提示词正文（六段式英文。复制素材包去出词，或直接粘/改）"));
    const ta = document.createElement("textarea");
    ta.className = "seg-ta";
    ta.rows = 10;
    ta.value = seg.prompt || "";
    ta.addEventListener("input", () => { seg.prompt = ta.value; markDirty(); scheduleFlushSegs(); });
    ta.addEventListener("blur", () => { clearTimeout(segFlushTimer); flushSegs(); });
    pw.appendChild(ta);
    left.appendChild(pw);
    if (!tr_) {
      const cw = el("div", "field");
      cw.appendChild(el("label", null, "中文对照（可选）"));
      const ta2 = document.createElement("textarea");
      ta2.className = "seg-ta small";
      ta2.rows = 4;
      ta2.value = seg.contrast || "";
      ta2.addEventListener("input", () => { seg.contrast = ta2.value; markDirty(); scheduleFlushSegs(); });
      ta2.addEventListener("blur", () => { clearTimeout(segFlushTimer); flushSegs(); });
      cw.appendChild(ta2);
      left.appendChild(cw);
    }
    const arow = el("div", "row");
    // 本段出词骨架：默认跟随顶栏全局；选具体骨架或「不用」即本段覆写（落 段.md - 出词骨架：）
    const skSel = document.createElement("select");
    skSel.className = "seg-skel-sel";
    const skOpt = (txt, val) => { const o = el("option", null, txt); o.value = val; return o; };
    skSel.appendChild(skOpt("骨架：跟随上方", ""));
    skSel.appendChild(skOpt("骨架：不用", "__none"));
    for (const t of skelTemplates()) skSel.appendChild(skOpt("骨架：" + skelLabel(t), t.id));
    skSel.value = seg.skeleton || "";
    if (skSel.value !== (seg.skeleton || "")) skSel.value = "";
    skSel.title = "本段「骨架出词」「复制素材包」用哪个骨架；跟随上方＝顶栏全局骨架，段选了就用段自己的";
    skSel.addEventListener("click", (e) => e.stopPropagation());
    skSel.addEventListener("change", () => {
      if (skSel.value) seg.skeleton = skSel.value; else delete seg.skeleton;
      markDirty(); flushSegs(); render(); // 重渲＝背景档下拉显隐跟本段骨架走
    });
    arow.appendChild(skSel);
    // 本段背景档：同骨架口径——不选＝跟随顶栏全局，选了＝本段覆写（落 段.md - 背景档：）。
    // 只在本段实际命中的骨架含 {{BG_TIER}} 时显（没占位符它是死的，同顶栏逻辑）
    const segTpl = skelTplFor(seg);
    if (isTransfer() && segTpl && String(segTpl.content || "").includes("{{BG_TIER}}")) {
      const btSel = document.createElement("select");
      btSel.className = "seg-skel-sel";
      btSel.appendChild(skOpt("背景档：跟随上方", ""));
      for (const [k, v] of Object.entries(BG_TIERS)) btSel.appendChild(skOpt("背景档：" + v.label, k));
      btSel.value = seg.bgTier || "";
      if (btSel.value !== (seg.bgTier || "")) btSel.value = "";
      btSel.title = "本段骨架 {{BG_TIER}} 注入哪一档 <Subject 2>；跟随上方＝顶栏全局背景档，段选了就用段自己的";
      btSel.addEventListener("click", (e) => e.stopPropagation());
      btSel.addEventListener("change", () => {
        if (btSel.value) seg.bgTier = btSel.value; else delete seg.bgTier;
        markDirty(); flushSegs();
      });
      arow.appendChild(btSel);
    }
    arow.appendChild(btn("btn-ghost btn-mini", "复制本段素材包", async () => {
      const pack = DATA.buildSegmentPack({
        meta: { ...cur.meta, 总时长: state.T != null ? MAP.fmtSec(state.T) : "" },
        seg,
        segments: currentSegs(),
        subs: effSubs(),
        skeletonText: (() => { const t = skelTplFor(seg); return t ? injectBgTier(t.content, bgTierFor(seg)) : ""; })(),
        refImages: segRefItems(seg),
        map: MAP,
      });
      if (await copyText(pack)) toast(tr_ ? "素材包已复制（含本段驱动视频名与时长）" : "素材包已复制（含相对时间线与本段词）");
      else toast("复制失败，请手动选中文本复制", true);
    }));
    if (!tr_) arow.appendChild(btn("btn-ghost btn-mini", "切本段WAV", async () => {
      try {
        await ensureBuffer();
        const wav = await AUD.sliceToWavBlob(state.buffer, absFrom(seg.from), absFrom(seg.to));
        const a = document.createElement("a");
        a.href = URL.createObjectURL(wav);
        a.download = AUD.sliceFileName(seg.id, seg.from, seg.to);
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 8000);
      } catch (e) { toast(errText(e), true); }
    }, "校验切片起头是否踩在词上（生成时走同一段逻辑）"));
    arow.appendChild(btn("btn-ghost btn-mini", "骨架出词", (ev) => {
      genPromptBySkeleton(seg, ev.currentTarget.parentElement).catch((e) => {
        if (e && e.name !== "AbortError") note2(seg, "bad", errText(e));
      });
    }, "按本段骨架（未选＝上方全局）走文本 API 生成本段提示词"));
    left.appendChild(arow);

    // 出词附图：从组池挑、或单独导入 apirefs/（导入不进组池）；只给「骨架出词」的文本 API 看真图
    const aw = el("div", "seg-refs");
    const apiUsed = seg.apiRefs || [];
    // 名字解析：refs/（组池挑的）优先，回落 apirefs/（导入的）；缩略图缓存键分家防同名互抢
    const apiResolve = (name) => {
      const a = state.refs.find((x) => x.name === name);
      if (a) return { r: a, th: a };
      const b = state.apiRefsList.find((x) => x.name === name);
      return b ? { r: b, th: apiThumbRef(b) } : null;
    };
    const dfOn = seg.driveFrame !== false;
    aw.appendChild(el("span", "hint", apiUsed.length
      ? `出词附图 ${apiUsed.length} 张（只给文本 API 看，不喂 ComfyUI；驱动抽帧：${tr_ && seg.drive ? (dfOn ? "开" : "关") : "无驱动"}）`
      : "出词附图：未挑（从组池挑，或「导入出词附图」单独存 apirefs/——不进组池）"));
    const aRow = el("div", "ref-strip");
    apiUsed.forEach((name, i) => {
      const hit = apiResolve(name);
      const chip = el("span", "badge ref-pick" + (hit ? " is-on has-view" : " is-miss"));
      if (hit) chip.appendChild(refThumbNode(hit.th));
      chip.appendChild(el("i", "ref-no", String(i + 1)));
      chip.appendChild(el("span", "ref-nm", hit ? name : `${name}（文件已不在）`));
      chip.title = hit ? "出词时随消息发给文本 API 的第 " + (i + 1) + " 张；点 × 从本段摘掉（不删文件）" : "refs/ 与 apirefs/ 里都找不到了，点 × 摘掉引用";
      if (hit) chip.appendChild(refViewBtn(hit.th));
      const x = el("button", "ref-x", "×");
      x.type = "button";
      x.title = "从本段出词附图摘掉（不删文件、不动已挂）";
      x.addEventListener("click", (e) => {
        e.stopPropagation();
        seg.apiRefs = (seg.apiRefs || []).filter((n) => n !== name);
        if (!seg.apiRefs.length) delete seg.apiRefs;
        markDirty(); render(); flushSegs();
      });
      chip.appendChild(x);
      aRow.appendChild(chip);
    });
    // 自动抽帧也占一个可见位（不是用户挑的，只展示不 ×）：让「实际发几张」一眼数清
    if (tr_ && seg.drive && dfOn && apiUsed.length < 6) {
      const dchip = el("span", "badge ref-pick is-on is-auto");
      dchip.appendChild(el("i", "ref-no", String(apiUsed.length + 1)));
      dchip.appendChild(el("span", "ref-nm", `驱动视频抽帧（自动·改不删）`));
      dchip.title = "出词时自动从本段驱动视频中段抽 1 帧作为最后一张；用上面的「驱动抽帧」钮可关";
      dchip.addEventListener("click", (e) => e.stopPropagation());
      aRow.appendChild(dchip);
    }
    aRow.appendChild(filePick("导入出词附图", "image/*", async (files) => {
      const names = await importApiRefFiles(files); // 只落 apirefs/，不进组池/refs
      seg.apiRefs = [...new Set([...(seg.apiRefs || []), ...names])];
      markDirty(); render(); await flushSegs();
    }, true));
    if (state.apiPick.has(seg.id)) {
      const segGroup = groupOf(seg);
      const poolNames = segGroup ? segGroup.pool : state.refs.map((r) => r.name);
      const pool = poolNames.map((n) => state.refs.find((r) => r.name === n)).filter(Boolean);
      if (!pool.filter((r) => !apiUsed.includes(r.name)).length) aRow.appendChild(el("span", "hint", segGroup ? "本组池的图都已挑上（加图去 01 区组卡）" : "refs/ 的图都已挑上"));
      pool.filter((r) => !apiUsed.includes(r.name)).forEach((r) => {
        const chip = el("span", "badge ref-pick");
        chip.appendChild(refThumbNode(r));
        chip.appendChild(el("span", "ref-nm", r.name));
        chip.title = "点一下＝加进本段出词附图（只给文本 API 看，不影响 ComfyUI 已挂）";
        chip.addEventListener("click", (e) => {
          e.stopPropagation();
          seg.apiRefs = [...(seg.apiRefs || []), r.name];
          markDirty(); render(); flushSegs();
        });
        aRow.appendChild(chip);
      });
    }
    aRow.appendChild(btn("btn-ghost btn-mini", state.apiPick.has(seg.id) ? "收起组池" : "从组池挑", (e) => {
      e.stopPropagation();
      if (state.apiPick.has(seg.id)) state.apiPick.delete(seg.id); else state.apiPick.add(seg.id);
      render();
    }, "从本组图池挑现成的图给文本 API 看（只是选给谁看，不动组池与已挂）"));
    if (tr_ && seg.drive) {
      aRow.appendChild(btn("btn-ghost btn-mini" + (dfOn ? " is-on" : ""), dfOn ? "驱动抽帧：开" : "驱动抽帧：关", (e) => {
        e.stopPropagation();
        seg.driveFrame = !dfOn; // 开/关：出词是否自动抽驱动视频中段 1 帧
        markDirty(); render(); flushSegs();
      }, "骨架出词是否自动从本段驱动视频抽 1 帧（中段）发给文本 API 看真实场景；已手动挑了驱动画面图就关掉省一张"));
    }
    aw.appendChild(aRow);
    // 附图用途说明：不写＝模型只能猜每张图是干嘛的（换脸？服装？场景？）
    if (apiUsed.length) {
      const noteIn = document.createElement("input");
      noteIn.type = "text";
      noteIn.className = "api-note";
      noteIn.placeholder = "给 API 说明每张图的用途，如：图1=换脸参考（正脸） 图2=服装细节 图3=目标场景";
      noteIn.value = seg.apiNote || "";
      noteIn.addEventListener("click", (e) => e.stopPropagation());
      noteIn.addEventListener("input", () => { seg.apiNote = noteIn.value; markDirty(); scheduleFlushSegs(); });
      noteIn.addEventListener("blur", () => { seg.apiNote = noteIn.value.trim(); noteIn.value = seg.apiNote; clearTimeout(segFlushTimer); flushSegs(); });
      aw.appendChild(noteIn);
    }
    left.appendChild(aw);
    b.appendChild(left);

    // 右列：出片与取舍
    const right = el("div", "seg-side");
    const g = el("div");
    const genB = btn("btn-primary", state.busy.has(seg.id) ? "生成中…" : "出这一段", () => {
      if (state.busy.has(seg.id)) return;
      const ctrl = new AbortController();
      ctrl.signal._msCtrl = ctrl; // generateSeg/队列页停止位反查用
      state.segCtrl = ctrl;
      generateSeg(seg, ctrl.signal)
        .catch((e) => {
          const abort = (e && e.name === "AbortError") || /已停止/.test(String((e && e.message) || ""));
          if (abort) note2(seg, "", "已停止");
          else note2(seg, "bad", "失败：" + errText(e));
          endJob(seg, e, abort);
        })
        .finally(() => { state.busy.delete(seg.id); state.segCtrl = null; render(); });
    });
    if (st === "缺提示词") { genB.disabled = true; genB.title = "先把提示词正文填上"; }
    if (tr_ && !seg.drive) { genB.disabled = true; genB.title = "本段没挂驱动视频——那不是动作迁移"; }
    // 视频 API 后端不切音频（嘴不对），无音轨也能出画面 → 不拦；ComfyUI 对口型必须有音轨才谈口型
    if (!tr_ && state.backend !== "api" && !cur.meta["音频"]) { genB.disabled = true; genB.title = "先导音轨"; }
    if (!cur.meta["分支"]) { genB.disabled = true; genB.title = "先选分支（决定切段口径与喂什么素材）"; }
    g.appendChild(genB);
    if (state.busy.has(seg.id) && genB.title) {
      const stopB = btn("btn-ghost btn-mini", "停止本段", () => state.segCtrl && state.segCtrl.abort());
      g.appendChild(stopB);
    }
    // 运行态＝阶段名 + 真实用时走表（task-jobs 登记层）。旧的按耗时线性涨假百分比条已删。
    // 只在「本页在跑」或「登记层心跳还在」时显示——刷新遗留的死任务绝不在段卡上装成进行中。
    if (JOBS) {
      const jobId = state.jobIds[seg.id] || (JOBS.findOpen("motion", cur.name, seg.id) || {}).id || "";
      const job = jobId ? JOBS.get(jobId) : null;
      if (job && (state.busy.has(seg.id) || job.live)) {
        const pr = el("div", "gen-live");
        const gs = el("span", "gen-stage", job.status === "queued" ? "排队中" : (job.stage || "进行中"));
        gs.dataset.seg = seg.id;
        pr.appendChild(gs);
        const tm = el("span", "gen-timer");
        tm.dataset.seg = seg.id;
        tm.textContent = JOBS.fmtDur(Date.now() - job.startedAt);
        pr.appendChild(tm);
        g.appendChild(pr);
      }
    }
    right.appendChild(g);

    // 逐段「存后删除原文件」（同 02/03 卡）：默认开（跟全局默认），改了就记进逐段覆写表；回到默认＝删覆写。
    const toLabel = el("label", "video-takeover-box");
    const toChk = el("input"); toChk.type = "checkbox"; toChk.checked = takeoverOnForSeg(seg.id);
    toChk.addEventListener("change", () => {
      if (toChk.checked === motionTakeoverDefault) delete segTakeover[seg.id];
      else segTakeover[seg.id] = toChk.checked ? 1 : 0;
      persistSegTakeover();
    });
    toLabel.append(toChk, el("span", "video-takeover-name", "存后删除原文件"), el("span", "video-takeover-hint", "（删 ComfyUI 原件）"));
    toLabel.title = "开：本段视频成功存进项目后，直接删除 ComfyUI 输出目录里的原文件（项目已存一份，不再留双份；删除不可还原）。关：两边都留。";
    right.appendChild(toLabel);

    // 本段参考图：动作迁移只认本组池（group.pool），未归组段回落 refs/ 全量。
    // 两行分开：上＝已挂（每张必带 ×，含盘上已不存在的悬空名，否则那条引用再也摘不掉）；下＝可选（点一下挂上）。
    const rw = el("div", "seg-refs");
    const segGroup = groupOf(seg);
    const poolNames = segGroup ? segGroup.pool : state.refs.map((r) => r.name);
    const poolRefs = poolNames.map((n) => state.refs.find((r) => r.name === n)).filter(Boolean);
    const used = (seg.refs || []).slice();
    const offSet = new Set((seg.refsOff || []).filter((n) => used.includes(n))); // 已挂但取消喂
    const hitN = segRefItems(seg).length;
    const miss = used.filter((n) => !state.refs.some((r) => r.name === n)); // 引用了但 refs/ 里已无此文件
    if (!state.busy.has(seg.id)) {
      rw.appendChild(el("span", "hint" + (miss.length ? " warn" : ""), used.length
        ? `本段挂 ${used.length} 张·喂 ${hitN} 张${offSet.size ? `（${offSet.size} 张未选不喂）` : ""}${miss.length ? `，${miss.length} 张已不在 refs/，点它的 × 摘掉引用` : ""}`
        : "本段未挂参考图"));
    }
    const dropRef = (name) => { // ×＝真摘掉：出 seg.refs，回图池
      seg.refs = (seg.refs || []).filter((n) => n !== name);
      if (!seg.refs.length) delete seg.refs;
      seg.refsOff = (seg.refsOff || []).filter((n) => n !== name);
      if (!seg.refsOff.length) delete seg.refsOff;
      markDirty(); render(); flushSegs();
    };
    const toggleRef = (name) => { // 点本体＝切选中/未选：仍挂在段上，只进出 refsOff，出片喂不喂随之变
      const off = new Set((seg.refsOff || []).filter((n) => used.includes(n)));
      if (off.has(name)) off.delete(name); else off.add(name);
      seg.refsOff = used.filter((n) => off.has(n));
      if (!seg.refsOff.length) delete seg.refsOff;
      markDirty(); render(); flushSegs();
    };
    if (used.length) {
      const onRow = el("div", "ref-strip");
      onRow.appendChild(el("span", "ref-cap", "已挂"));
      used.forEach((name, i) => {
        const r = state.refs.find((x) => x.name === name);
        const isOff = offSet.has(name);
        const chip = el("span", "badge ref-pick" + (r ? (isOff ? " is-off has-view" : " is-on has-view") : " is-miss"));
        if (r) chip.appendChild(refThumbNode(r));
        chip.appendChild(el("i", "ref-no", String(i + 1)));
        chip.appendChild(el("span", "ref-nm", r ? name : `${name}（文件已不在）`));
        chip.title = r
          ? (isOff ? "点一下＝重新喂这张（现挂着未选，出片跳过；× 才摘掉）" : "点一下＝本段不喂这张（仍挂在段上，出片跳过；× 才摘掉，看大图点放大镜）")
          : "这张在 refs/ 里已找不到，点一下摘掉引用";
        chip.addEventListener("click", (e) => { e.stopPropagation(); if (r) toggleRef(name); else dropRef(name); });
        if (r) chip.appendChild(refViewBtn(r));
        const x = el("button", "ref-x", "×");
        x.type = "button";
        x.title = r ? "从本段摘掉这张（回图池，不删磁盘文件）" : "摘掉这条失效引用（不删磁盘文件）";
        x.addEventListener("click", (e) => { e.stopPropagation(); dropRef(name); });
        chip.appendChild(x);
        if (state.refBad[name]) { chip.classList.add("is-bad"); chip.title = `${name}：${state.refBad[name]}，出片会跳过这张`; }
        onRow.appendChild(chip);
      });
      const allOff = used.every((n) => offSet.has(n));
      onRow.appendChild(btn("btn-ghost btn-mini", allOff ? "本段全喂" : "本段全不喂", (e) => {
        e.stopPropagation();
        if (allOff) delete seg.refsOff;
        else seg.refsOff = used.slice();
        markDirty(); render(); flushSegs();
      }, allOff ? "把已挂的图全部重新喂上" : "把已挂的图全部取消喂（仍挂在段上，出片不喂；点各张 × 才真正摘掉）"));
      rw.appendChild(onRow);
    }
    const offRow = el("div", "ref-strip");
    offRow.appendChild(el("span", "ref-cap", segGroup ? `组池 ${segGroup.name}` : "图池"));
    const off = poolRefs.filter((r) => !used.includes(r.name));
    if (!off.length) offRow.appendChild(el("span", "hint", segGroup ? "本组池里已导入的都挂上了（加图去 01 区组卡）" : "refs/ 里已导入的都挂上了"));
    off.forEach((r) => {
      const chip = el("span", "badge ref-pick");
      chip.appendChild(refThumbNode(r));
      chip.appendChild(el("span", "ref-nm", r.name));
      chip.title = "点一下＝挂到本段（只是引用这张图，不动文件）";
      chip.addEventListener("click", (e) => {
        e.stopPropagation();
        seg.refs = [...(seg.refs || []), r.name];
        markDirty(); render(); flushSegs();
      });
      // 已归组段：池子归 01 区组卡管，这里只挑不删；未归组段 ×＝从 refs/ 删文件
      if (!segGroup) {
        const x = el("button", "ref-x", "×");
        x.type = "button";
        x.title = "从 refs/ 删掉这张图（不可恢复）";
        x.addEventListener("click", (e) => {
          e.stopPropagation();
          delPoolRef(r);
        });
        chip.appendChild(x);
      }
      offRow.appendChild(chip);
    });
    // 组池默认收起；未归组段回落 refs/ 全量池
    const fold = btn("btn-ghost btn-mini", state.refPick.has(seg.id) ? "收起图池" : (segGroup ? "从组池挑图" : "从图池挑图"), (e) => {
      e.stopPropagation();
      if (state.refPick.has(seg.id)) state.refPick.delete(seg.id); else state.refPick.add(seg.id);
      markDirty(); render();
    }, segGroup ? "本组图池在 01 区组卡维护；这里只是挑图，挂没挂上只影响本段" : "refs/ 是所有段共用的存放目录，这里只是挑图；不点不显示，挂没挂上只影响本段");
    const imp = filePick(segGroup ? "导入进组池并挂本段" : "导入并挂本段", "image/*", async (files) => {
      const names = await importRefFiles(files);
      if (segGroup) for (const n of names) if (!segGroup.pool.includes(n)) segGroup.pool.push(n);
      seg.refs = [...new Set([...(seg.refs || []), ...names])];
      markDirty(); render(); await flushSegs();
    }, true);
    const actRow = el("div", "ref-strip");
    if (poolRefs.length) actRow.appendChild(fold);
    actRow.appendChild(imp);
    rw.appendChild(actRow);
    if (state.refPick.has(seg.id)) rw.appendChild(offRow);
    right.appendChild(rw);

    // 动作迁移：驱动随段——段卡就地挂/换/摘本段驱动（不建组）；组只是标签＋图池
    if (tr_) {
      const dw = el("div", "drive-box");
      dw.appendChild(el("span", "hint", "本段驱动视频（只属本段）"));
      if (seg.drive) {
        const vb = videoBox("", true);
        dw.appendChild(vb.box);
        attachDrive(seg, vb.vd);
        const dr = el("div", "row");
        dr.appendChild(el("span", "dname", `${segGroup ? segGroup.name + " · " : ""}${seg.drive}`));
        dr.appendChild(filePick("换一条", "video/*", (f) => setSegDrive(seg, f).catch((e) => toast(errText(e), true))));
        dr.appendChild(btn("btn-ghost btn-mini", "摘掉", () => {
          if (!window.confirm(`清掉 ${seg.id} 的驱动「${seg.drive}」？该段变「缺驱动」（仍在组里，文件不删）。`)) return;
          removeDrive(seg);
        }));
        dw.appendChild(dr);
      } else {
        dw.appendChild(el("p", "warn", "本段还没挂驱动视频——出片前必须挂一条（只影响本段）。"));
      }
      const gr = el("div", "row");
      if (!seg.drive) {
        gr.appendChild(filePick("挂一条驱动", "video/*", (f) => setSegDrive(seg, f).catch((e) => toast(errText(e), true))));
      }
      if (curGroups().length) {
        const sel = document.createElement("select");
        const ph = el("option", null, seg.gid ? "并入其它组…" : "并入已有组…");
        ph.value = "";
        sel.appendChild(ph);
        for (const g of curGroups()) {
          if (g.id === seg.gid) continue;
          const o = el("option", null, `${g.name} · 池 ${g.pool.length} 张`);
          o.value = g.id;
          sel.appendChild(o);
        }
        if (seg.gid) {
          const out = el("option", null, "── 移出本组");
          out.value = "__out__";
          sel.appendChild(out);
        }
        sel.addEventListener("change", () => {
          if (sel.value === "__out__") { detachGroup(seg); toast(`${seg.id} 已移出组（驱动保留）`); return; }
          const g = curGroups().find((x) => x.id === sel.value);
          if (!g) return;
          moveSegToGroup(seg, g); // 只换标签＋裁 refs 到新池；驱动与时长不动
          markDirty(); render(); flushSegs();
          toast(`${seg.id} 已并入「${g.name}」（驱动不变）`);
        });
        gr.appendChild(sel);
      }
      if (gr.children.length) dw.appendChild(gr);
      right.appendChild(dw);
    }

    const vinfo = (cur.videos && cur.videos[seg.id]) || { file: "", versions: [] };
    if (vinfo.file) {
      const vw = el("div", "clip-box");
      vw.appendChild(el("span", "hint", "本段成片"));
      const vb = videoBox("", false);
      vw.appendChild(vb.box);
      attachClip(seg, vinfo.file, vb.vd);
      const vr = el("div", "ver-row");
      vr.appendChild(el("span", null, vinfo.pinned ? `已钉 ${vinfo.file}` : `最新 ${vinfo.file}（未钉版）`));
      if (vinfo.versions.length > 1) {
        const sel = document.createElement("select");
        for (const v of [...vinfo.versions].reverse()) {
          const o = el("option", null, v.name);
          o.value = v.name;
          if (v.name === vinfo.file) o.selected = true;
          sel.appendChild(o);
        }
        sel.addEventListener("change", () => pinAdopted(seg.id, sel.value));
        vr.appendChild(sel);
      }
      if (!vinfo.pinned) vr.appendChild(btn("btn-ghost btn-mini", "钉定当前版", () => pinAdopted(seg.id, vinfo.file)));
      vr.appendChild(el("span", "hint", `共 ${vinfo.versions.length} 版`));
      vw.appendChild(vr);
      right.appendChild(vw);
    } else {
      right.appendChild(el("p", "gen-note", "还没出过片。出完自动进 videos/。"));
    }
    b.appendChild(right);
    card.appendChild(b);
    return card;
  }

  async function attachDrive(seg, vd) {
    const hit = state.driveClips[seg.id];
    if (hit && hit.file === seg.drive && hit.url) { vd.src = hit.url; return; }
    if (hit && hit.url) URL.revokeObjectURL(hit.url);
    try {
      const blob = await FS.readBlob(state.token, workRel(state.cur.name, `${DATA.DRIVE_DIR}/${seg.drive}`));
      const url = URL.createObjectURL(blob);
      state.driveClips[seg.id] = { file: seg.drive, url };
      vd.src = url;
    } catch (e) {
      vd.closest(".vbox").replaceWith(el("p", "gen-note bad", "驱动视频读不到（文件可能被手删了）：" + errText(e)));
    }
  }

  async function attachClip(seg, file, vd) {
    const hit = state.clips[seg.id];
    if (hit && hit.file === file && hit.url) { vd.src = hit.url; return; }
    if (hit && hit.url) URL.revokeObjectURL(hit.url);
    try {
      const blob = await FS.readBlob(state.token, workRel(state.cur.name, `${DATA.VIDEOS_DIR}/${file}`));
      const url = URL.createObjectURL(blob);
      state.clips[seg.id] = { file, url };
      vd.src = url;
    } catch (e) {
      (vd.closest(".vbox") || vd).replaceWith(el("p", "gen-note bad", "预览读不到：" + errText(e)));
    }
  }
  function note2(seg, cls, text) {
    state.notes2[seg.id] = { cls, text };
    // 「run」是阶段过渡话（阶段步骤条已记），只把结果类（ok/bad/停）同步进台账日志，避免重复刷屏；
    // 且只写还没结束的当前任务——事后（出词等）不再往已完成行续写
    const jobId = state.jobIds[seg.id];
    const live = jobId && JOBS ? JOBS.get(jobId) : null;
    if (live && cls !== "run" && (live.status === "queued" || live.status === "running")) JOBS.log(jobId, text, cls);
    for (const card of body.querySelectorAll(".seg-card")) {
      if (!card.textContent.includes(seg.id)) continue;
      let p = card.querySelector(".gen-note");
      if (!p) { p = el("p"); card.insertBefore(p, card.querySelector(".seg-body") || null); }
      p.className = "gen-note " + cls;
      p.textContent = text;
      return;
    }
  }
  /* ---- 任务登记（task-jobs.js）：只加记录，不改切段/出片主流程 ---- */
  function jobFor(seg) {
    if (!JOBS || !state.cur) return "";
    let id = state.jobIds[seg.id];
    const job = id ? JOBS.get(id) : null;
    if (job) {
      // 上一轮已到终态（重试复用旧行）：重开；还在排队/进行中的行直接续用
      if (job.status !== "queued" && job.status !== "running") JOBS.reopen(id);
      return id;
    }
    const open = JOBS.findOpen("motion", state.cur.name, seg.id);
    if (open) { state.jobIds[seg.id] = open.id; return open.id; }
    id = JOBS.start({
      module: "motion", work: state.cur.name, segNo: seg.id,
      label: `${seg.id} ${seg.title || ""}·${isTransfer() ? "动作迁移" : "对口型"}`.trim(),
      status: "queued", meta: { backend: "", file: "" },
    });
    state.jobIds[seg.id] = id;
    return id;
  }
  // 队列页「重试」意图：打开作品时取走，勾上对应段并复用旧任务 id（下次出片刷新同一条记录）
  function consumeRetries() {
    if (!JOBS || !state.cur) return;
    const hits = JOBS.takeRetries(state.cur.name);
    if (!hits.length) return;
    const segs = currentSegs();
    let n = 0;
    hits.forEach((job) => {
      const seg = segs.find((s) => s.id === job.segNo);
      if (!seg) return;
      state.pick.add(seg.id);
      state.jobIds[seg.id] = job.id; // 复用旧任务：重跑刷新同一条台账，不堆重复行
      n += 1;
    });
    if (n) { toast(`队列重试：已勾上 ${n} 段，点「生成已勾段」重跑`); render(); }
  }
  function stageJob(seg, name, note) {
    const id = state.jobIds[seg.id];
    if (!JOBS || !id) return;
    const job = JOBS.stage(id, name, note);
    // 段卡上就地刷新阶段名（不整页 render——正在输入的 textarea 会丢焦点，同 story 的坑）
    const st = job && job.status === "queued" ? "排队中" : (job && job.stage) || "";
    for (const card of body.querySelectorAll(".seg-card")) {
      const g = card.querySelector(`.gen-live .gen-stage[data-seg="${CSS.escape(seg.id)}"]`);
      if (g) g.textContent = st;
    }
  }
  function endJob(seg, e, aborted) {
    const id = state.jobIds[seg.id];
    if (!JOBS || !id) return;
    const job = JOBS.get(id);
    if (!job || job.status === "done") return;
    if (aborted || (e && (e.name === "AbortError" || /已停止/.test(String(e && e.message || ""))))) JOBS.stopped(id);
    else if (e) JOBS.fail(id, e);
    JOBS.clearStop(id);
  }
  async function pinAdopted(segId, file) {
    const map = { ...(state.cur.adopted || {}), [segId]: file };
    await FS.writeText(state.token, workRel(state.cur.name, DATA.ADOPT_FILE), DATA.serializeAdopted(map));
    touchRecent(state.proj);
    state.cur.adopted = map;
    const v = state.cur.videos[segId];
    if (v) { v.file = file; v.pinned = !!v.versions.find((x) => x.name === file); }
    toast(`已钉定 ${segId} 用 ${file}（写 采用.md）`);
    render();
  }

  /* ---- 骨架出词（文本 API，可选通道） ---- */
  // 出词附图＝seg.apiRefs（名字先查 refs/（组池挑的）再查 apirefs/（单独导入的））；
  // 动作迁移再自动抽驱动中段 1 帧给模型看真实场景。上限 6 张防 body 撑爆；单张读失败跳过不拦整次出词。
  async function segPromptImages(seg) {
    const out = [];
    const push = async (p) => { try { out.push(await p()); } catch (_) { /* 读不动就少发一张 */ } };
    for (const name of seg.apiRefs || []) {
      if (out.length >= 6) break;
      const r = state.refs.find((x) => x.name === name) || state.apiRefsList.find((x) => x.name === name);
      if (!r) continue;
      await push(async () => compressDataUrl(await blobToDataUrl(await FS.readBlob(state.token, r.path))));
    }
    let hasDrive = false;
    // seg.driveFrame !== false（缺省＝开，兼容旧段）：段卡「驱动抽帧」钮可关掉
    if (isTransfer() && seg.drive && seg.driveFrame !== false && out.length < 6) {
      const before = out.length;
      await push(async () => {
        const blob = await FS.readBlob(state.token, workRel(state.cur.name, `${DATA.DRIVE_DIR}/${seg.drive}`));
        return grabVideoFrame(blob);
      });
      hasDrive = out.length > before;
    }
    return { images: out, hasDrive };
  }
  function blobToDataUrl(blob) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result));
      r.onerror = () => rej(new Error("图读取失败"));
      r.readAsDataURL(blob);
    });
  }
  // 等比压到长边 ≤1024 转 jpeg，直接发原图会把请求体撑爆（story-img refToDataUrl 同口径）
  function compressDataUrl(dataUrl) {
    return new Promise((res) => {
      const im = new Image();
      im.onload = () => {
        const max = 1024, w = im.naturalWidth || im.width, h = im.naturalHeight || im.height;
        const s = Math.min(1, max / Math.max(w, h));
        if (s >= 1) return res(dataUrl);
        const cv = document.createElement("canvas");
        cv.width = Math.max(1, Math.round(w * s)); cv.height = Math.max(1, Math.round(h * s));
        cv.getContext("2d").drawImage(im, 0, 0, cv.width, cv.height);
        try { res(cv.toDataURL("image/jpeg", 0.82)); } catch (_) { res(dataUrl); }
      };
      im.onerror = () => res(dataUrl);
      im.src = dataUrl;
    });
  }
  // 抽驱动视频中段一帧（给模型看真实场景写 <Subject 2>）；解码失败抛错由上层跳过
  function grabVideoFrame(blob) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(blob);
      const vd = document.createElement("video");
      vd.muted = true; vd.preload = "auto"; vd.playsInline = true; vd.src = url;
      let done = false;
      const finish = (v) => { if (done) return; done = true; URL.revokeObjectURL(url); v ? res(v) : rej(new Error("抽帧失败")); };
      const grab = () => {
        const max = 1024, w = vd.videoWidth, h = vd.videoHeight;
        if (!w || !h) return finish("");
        const s = Math.min(1, max / Math.max(w, h));
        const cv = document.createElement("canvas");
        cv.width = Math.round(w * s); cv.height = Math.round(h * s);
        cv.getContext("2d").drawImage(vd, 0, 0, cv.width, cv.height);
        try { finish(cv.toDataURL("image/jpeg", 0.82)); } catch (_) { finish(""); }
      };
      vd.addEventListener("loadeddata", () => { const d = vd.duration; vd.currentTime = Number.isFinite(d) && d > 0 ? d / 2 : 0.1; });
      vd.addEventListener("seeked", grab, { once: true });
      vd.addEventListener("error", () => finish(""));
      setTimeout(() => finish(""), 8000); // 解码卡住兜底
    });
  }

  async function genPromptBySkeleton(seg, host) {
    if (!GEN) { toast("story-gen.js 未加载（文本 API 骨架通道不可用）", true); return; }
    const tpl = skelTplFor(seg);
    const pack = DATA.buildSegmentPack({
      meta: { ...state.cur.meta, 总时长: state.T != null ? MAP.fmtSec(state.T) : "" },
      seg,
      segments: currentSegs(),
      subs: effSubs(),
      skeletonText: tpl ? injectBgTier(tpl.content, bgTierFor(seg)) : "",
      refImages: segRefItems(seg),
      map: MAP,
      driveFile: seg.drive ? `${DATA.DRIVE_DIR}/${seg.drive}` : "",
    });
    const ctrl = new AbortController();
    const stop = btn("btn-ghost btn-mini", "停止出词", () => ctrl.abort());
    if (host) host.appendChild(stop);
    note2(seg, "run", "读取参考图…");
    const { images: imgs, hasDrive } = await segPromptImages(seg);
    note2(seg, "run", imgs.length ? `文本 API 出词中（附 ${imgs.length} 图）…` : "文本 API 出词中…");
    const sys = tpl ? injectBgTier(tpl.content, bgTierFor(seg)) : (isTransfer()
      ? "你是数字人动作迁移提示词写手。本段有驱动视频提供动作与时长：按素材包输出 H3 动作迁移提示词正文（默认中文），只写该出现的角色/服装/场景/镜头，动作按驱动视频为准不要另编；只输出提示词正文这一块，不要解释。"
      : "你是数字人短视频提示词写手。按素材包输出 H3 六段式英文提示词正文（含 Timeline），另附中文对照块；只输出这两块，不要解释。");
    // 附图＝给文本模型看真图写外观/场景；输出里的 <Picture N> 仍按素材包「已挂」顺序编号，
    // 与附图不是一一对应（附图只是视觉参考，末张若是驱动抽帧＝真实场景，供写 <Subject 2>）。
    // 用户填的「附图用途」（seg.apiNote）原样带上，否则模型只能猜每张图是换脸/服装/场景中的哪个。
    const imgNote = imgs.length
      ? "\n\n【随本消息附真实图片，仅供你看图写准外观/服装/场景材质】这些附图 ≠ 输出的 <Picture N> 编号——"
        + "正文里的 <Picture N> 一律按素材包『已挂参考图』的顺序写，别按附图重编号。"
        + (hasDrive ? "其中最后 1 张＝驱动视频抽帧（真实场景/背景，照它写 <Subject 2>）。" : "")
        + "照真图逐项写，别只看文件名编。"
        + (String(seg.apiNote || "").trim() ? "\n【附图用途（创作者说明，按附图出现顺序对应）】" + String(seg.apiNote).trim() : "")
      : "";
    try {
      let r;
      try {
        r = await GEN.generate({ system: sys, user: pack + imgNote, maxTokens: 8192, signal: ctrl.signal, images: imgs });
      } catch (e) {
        // 附真图失败（多为模型不支持视觉）且没被手动停止 → 退回纯文本再跑一次，别整次出词废掉
        if (!imgs.length || (e && e.name === "AbortError") || ctrl.signal.aborted) throw e;
        toast("附图出词失败（模型可能不支持视觉），改纯文本重试", true);
        note2(seg, "run", "纯文本重试中…");
        r = await GEN.generate({ system: sys, user: pack, maxTokens: 8192, signal: ctrl.signal });
      }
      // 动作迁移＝整块中文正文，不切双语（没有中文对照框）；对口型仍是英 en 进 prompt、中 zh 进 contrast
      if (isTransfer()) {
        seg.prompt = stripOuterFence(String(r.content || "").trim());
      } else {
        const split = RENDER && RENDER.splitBilingualBody ? RENDER.splitBilingualBody(r.content) : null;
        seg.prompt = (split && split.en) ? split.en : String(r.content || "").trim();
        if (split && split.zh) seg.contrast = split.zh;
      }
      markDirty();
      await flushSegs(); // 出词结果立刻落 段.md，刷新不丢（文本框防抖自动存同口径，不靠手点保存）
      note2(seg, "ok", "出词完成（已写入 段.md）——检查后可再调，改动仍走保存");
      render();
    } catch (e) {
      if (e && e.name === "AbortError") note2(seg, "", "已停止出词");
      else note2(seg, "bad", "出词失败：" + errText(e));
    } finally {
      stop.remove();
    }
  }

  /* ---- 出片（ComfyUI：对口型验音频槽、动作迁移验视频槽，缺槽一律硬拦不假出片；对口型可切视频 API＝无音频入参只出画面） ---- */
  async function generateSeg(seg, signal) {
    // 登记先行：预检失败（未就绪/没挂驱动/切片越界）也是要看原因的失败
    const jobId = jobFor(seg);
    const segCtrl = (signal && signal._msCtrl) || null;
    if (JOBS && jobId) {
      const st0 = JOBS.get(jobId);
      if (st0 && st0.status === "queued") JOBS.stage(jobId, "read");
      JOBS.beat(jobId);
    }
    if (!IMG || !VID) throw new Error("story-img / story-video 未加载，刷新页面");
    const tr_ = isTransfer();
    const useApi = !tr_ && state.backend === "api"; // 动作迁移恒 comfy；对口型可切视频 API（无音频入参）
    const cfg = IMG.comfyConfig();
    if (!useApi) {
      if (!cfg.ready) throw new Error(`ComfyUI 未就绪（缺：${cfg.missing.join("、")}）。到画布「设置 · API设置」补全。`);
      if (!state.wf) throw new Error("先选一个 ComfyUI 视频工作流");
    } else {
      const vc = VID.resolveVideoConfig(state.apiTransit || "", "");
      if (!vc.ready) throw new Error(`视频 API 未就绪（缺：${vc.missing.join("、")}）。到「设置 · 视频API来源设置」补全，或切回 ComfyUI。`);
    }
    if (!String(seg.prompt || "").trim()) throw new Error("本段提示词正文为空");
    if (!tr_ && !useApi && !state.cur.meta["音频"]) throw new Error("先导入音轨——对口型没原音频就没口型");

    state.busy.add(seg.id);
    render();
    const t0 = (JOBS && jobId && (JOBS.get(jobId) || {}).startedAt) || Date.now(); // 走表起点＝任务登记时刻（含排队），与台账耗时同口径
    // 阶段化进度＝从提交起秒数走表（mm:ss）＋真实阶段名，不再画按耗时瞎涨的假百分比条
    const tick = setInterval(() => {
      if (JOBS && jobId) {
        if (JOBS.shouldStop(jobId)) {
          JOBS.clearStop(jobId);
          if (segCtrl) segCtrl.abort();
          else if (state.abort) state.abort.abort(); // 批量当前段：signal 直接透传给 story-video
        } else JOBS.beat(jobId);
      }
      const el2 = body.querySelector(`.gen-timer[data-seg="${CSS.escape(seg.id)}"]`);
      if (el2) el2.textContent = JOBS ? JOBS.fmtDur(Date.now() - t0) : "";
    }, 2000);
    try {
      if (JOBS && jobId) JOBS.setMeta(jobId, { work: state.cur.name, wf: useApi ? "" : state.wf, backend: useApi ? "api" : "comfy" });
      stageJob(seg, "read", "本地准备");
      let result;
      let blob;
      if (useApi) {
        // 视频 API：无音频入参（嘴不对），参考图截前 3 张发 dataURL，时长/比例/分辨率走固定档。
        const dataUrls = [];
        for (const r of segRefItems(seg)) {
          if (dataUrls.length >= 3) break;
          try { dataUrls.push(compressDataUrl(await blobToDataUrl(await FS.readBlob(state.token, r.path)))); } catch (_) { toast(`参考图 ${r.name} 读不到，本段不带它`, true); }
        }
        const segSec = seg.sec != null ? MAP.roundSec(seg.sec) : MAP.roundSec(seg.to - seg.from);
        const durFixed = Number(state.apiDuration) || 0;
        stageJob(seg, "submit", "提交视频 API…");
        result = await VID.generateVideo({
          prompt: seg.prompt, images: dataUrls,
          duration: durFixed || segSec,
          aspectRatio: state.apiRatio || "16:9", resolution: state.apiResolution,
          profileId: state.apiTransit || undefined, model: state.apiModel || undefined, signal,
        });
        stageJob(seg, "fetch", "取回成片…");
        blob = await VID.resultToBlob(result, signal);
      } else {
      const offGroups = await resolveOffGroups(state.wf);
      const probe = await IMG.comfyReadWorkflow(cfg.base, cfg.key, state.wf, { offGroups });
      let wav = null;
      let driveBlob = null;
      if (tr_) {
        // 驱动视频是主体：没挂或工作流没视频槽都必须拦——照样出片＝出了个跟驱动动作无关的片子
        if (!seg.drive) throw new Error("本段没挂驱动视频，那不是动作迁移。到「驱动视频」区导入，或在段卡里挂一条。");
        if (typeof IMG.hasVideoInput !== "function" || !IMG.hasVideoInput(probe)) {
          throw new Error("工作流没有视频输入节点（VHS_LoadVideo / LoadVideo / DT_MediaLoader 的 videos 槽），驱动视频接不进去。换带动作迁移视频槽的工作流，或到画布把视频加载节点接上再存。");
        }
        note2(seg, "run", `读本段驱动视频 ${seg.drive}…`);
        driveBlob = await FS.readBlob(state.token, workRel(state.cur.name, `${DATA.DRIVE_DIR}/${seg.drive}`));
      } else {
        // 预检①：工作流必须有音频槽（story 侧缺槽只 warn；对口型缺槽＝假成功，拦死）
        if (!IMG.hasAudioInput(probe)) {
          throw new Error(`工作流没有音频输入节点（LoadAudio / DT_MediaLoader 的 audios 槽），原音频接不进去。换带音频槽的工作流，或到画布把音频节点接上再存。`);
        }
        if (!state.buffer) await ensureBuffer();
        // 预检②：段止点（绝对坐标＝截取起点+a）不能超出音频实际长度（切出空 WAV＝嘴不动）
        if (state.buffer && absFrom(seg.to) > state.buffer.duration + 0.05) {
          throw new Error(`本段止点（绝对 ${MAP.fmtSec(absFrom(seg.to))}s）超出音频实际 ${MAP.fmtSec(state.buffer.duration)}s，切出来是空音频。回切段表或截取区间改对。`);
        }
        note2(seg, "run", "切本段音频…");
        wav = await AUD.sliceToWavBlob(state.buffer, absFrom(seg.from), absFrom(seg.to));
      }

      const images = [];
      for (const r of segRefItems(seg)) {
        try { images.push(await FS.readBlob(state.token, r.path)); } catch (_) { toast(`参考图 ${r.name} 读不到，本段不带它`, true); }
      }

      // 模板命中＝白名单 def 垫底、本页覆写覆盖（用户没动的项也吃模板默认值；空覆写回落 def/文件原值）
      let edits = state.wfTpl && window.__MS_WF_TPL__
        ? __MS_WF_TPL__.mergeEdits(state.wfTpl.mode, state.wfEdits)
        : { ...(state.wfEdits || {}) };
      const secF = await IMG.comfySecondsField(state.wf, offGroups);
      // 注入值一位小数直注（别学 story 的 parseInt——截掉 0.5 秒嘴就对不上/动作少一帧）
      // 优先级：动作迁移＝段卡时长（手改 seg.sec ＞ 驱动默认 seg.to-from）无条件盖过弹层秒数字段——驱动就是动作本体，
      //   旧「面板手填优先」会把成片截成面板旧值（用户实测：面板拖 3、驱动 15，结果出 3s）；
      //   对口型＝仍「面板手填优先」（秒数字段语义可能不同，尊重手动，不回归）。
      const secManual = secF && state.wfEdits[secF.nodeId] && secF.key in state.wfEdits[secF.nodeId]; // 只认本页手填
      if (secF && (tr_ || !secManual)) {
        const wantSec = seg.sec != null ? MAP.roundSec(seg.sec) : MAP.roundSec(seg.to - seg.from);
        edits = { ...edits, [secF.nodeId]: { ...(edits[secF.nodeId] || {}), [secF.key]: wantSec } };
      }

      const args = {
        prompt: seg.prompt,
        images,
        workflowPath: state.wf,
        paramEdits: edits,
        offGroups,
        authoritative: state.auth,
        onWarn: (msg) => toast(msg, true),
        signal,
        onBackend: (name) => { if (JOBS && jobId) JOBS.setMeta(jobId, { backend: name }); },
        // 真信号来自 story-video 轮询（读工作流/上传/提交/排队/生成中/取回），全走同名阶段
        onStage: (name) => stageJob(seg, name),
        onSubmit: (promptId, base) => { if (JOBS && jobId) JOBS.registerComfy(jobId, promptId, base); },
      };
      if (tr_) {
        stageJob(seg, "upload", `驱动 ${seg.drive}`);
        args.videos = [{ blob: driveBlob, fileName: seg.drive }];
      } else {
        stageJob(seg, "upload", `${images.length} 图 + 音频切片`);
        args.audios = [{ blob: wav, fileName: AUD.sliceFileName(seg.id, seg.from, seg.to) }];
      }
      result = await VID.generateVideoComfy(args);
      blob = await VID.resultToBlob(result, signal);
      }
      stageJob(seg, "save");
      // 扩展名跟 ComfyUI 输出真实文件名（result.comfySource.name），拿不到再按 mp4 落
      const ext = (/\.(mp4|webm|mov|m4v|mkv)$/i.exec(String(result.comfySource?.name || blob.name || "")) || [])[1]?.toLowerCase() || "mp4";
      const nxt = await DATA.nextSegVideoName(FS, state.token, state.cur.name, seg.id, ext);
      await FS.writeBinary(state.token, `${nxt.dir}/${nxt.name}`, blob, blob.type || "video/mp4");
      // resultToBlob 返回裸 Blob，comfySource 挂在 result 上（story 同款口径）；清 ComfyUI 原件失败不伤已落盘成片
      // 必须不 await：server 端清理要问 /system_stats+/api/assets（各 60s 超时），ComfyUI 忙时这个请求能挂两分钟，
      // await 它＝按钮卡在「生成中…」出不来（成片其实早落盘了）。辅助操作，静默放后台。
      if (result.comfySource && takeoverOnForSeg(seg.id)) {
        fetch("/__comfy_cleanup/", {
          method: "POST", headers: { "Content-Type": "application/json" }, mode: "same-origin",
          body: JSON.stringify({ base: result.comfySource.base, files: [result.comfySource] }),
        }).catch(() => { /* 清理失败不伤已落盘成片 */ });
      }
      note2(seg, "ok", `已落盘 ${nxt.name}`);
      touchRecent(state.proj); // 成片写盘＝项目最小编辑
      if (JOBS && jobId) JOBS.finish(jobId, { file: nxt.name });
      const scan = await DATA.scanWork(FS, RENDER, MAP, state.token, state.cur.name);
      state.cur.videos = scan.videos;
      state.cur.adopted = scan.adopted;
      const shown = (state.cur.videos[seg.id] || {}).file;
      if (shown && shown !== nxt.name) {
        // 钉版机制：预览认 采用.md 的钉名，新片只进版本下拉——不提醒会被当成「没生效」
        toast(`${seg.id} 出片完成：${nxt.name}。预览仍显已钉的 ${shown}，到下方下拉切新版或点「钉定当前版」。`, true);
      } else {
        toast(`${seg.id} 出片完成：${nxt.name}`);
      }
    } finally {
      clearInterval(tick);
      // busy 由生成者自己回收：批量路径（batchGen）直接 await 本函数，外层没有单段按钮的 finally，
      // 不清＝跑完的段卡永久显示「生成中…」
      if (state.busy.delete(seg.id)) render();
    }
  }
  // 出片结果统一收口见 endJob（成功走 finish、失败/停止走 fail/stopped）

  async function batchGen() {
    const targets = currentSegs().filter((s) => state.pick.has(s.id));
    if (!targets.length) { toast("没勾任何段", true); return; }
    state.abort = new AbortController(); // 整批主控（「停止生成」按钮）
    let okN = 0;
    let badN = 0;
    // 全部预登记为「排队中」——串行队列里未跑的段也有等待态，tasks 页刷新后同样看得到
    if (JOBS) {
      for (const seg of targets) {
        if (!state.jobIds[seg.id] || !JOBS.get(state.jobIds[seg.id])) {
          const id = JOBS.start({
            module: "motion", work: state.cur.name, segNo: seg.id,
            label: `${seg.id} ${seg.title || ""}·${isTransfer() ? "动作迁移" : "对口型"}`.trim(),
            status: "queued", meta: { backend: "", file: "", batch: true },
          });
          state.jobIds[seg.id] = id;
        }
      }
    }
    render();
    for (const seg of targets) {
      if (state.abort.signal.aborted) break;
      if (JOBS) {
        // 批量在跑＝本页是整串任务的 owner：给所有未结束任务续心跳，排队段不误判「已中断」
        for (const s of targets) {
          const q = state.jobIds[s.id];
          const j = q && JOBS.get(q);
          if (!j || (j.status !== "queued" && j.status !== "running")) continue;
          if (s.id !== seg.id && JOBS.shouldStop(q)) { JOBS.clearStop(q); JOBS.stopped(q, "队列页停止（未开跑）"); continue; }
          JOBS.beat(q);
        }
        const jid = state.jobIds[seg.id]; if (jid) { JOBS.log(jid, "轮到本段（串行队列）", ""); JOBS.beat(jid); }
      }
      if (!String(seg.prompt || "").trim()) { note2(seg, "bad", "跳过：提示词为空"); if (JOBS && state.jobIds[seg.id]) JOBS.fail(state.jobIds[seg.id], "提示词为空（批量跳过）"); badN += 1; continue; }
      if (isTransfer() && !seg.drive) { note2(seg, "bad", "跳过：本段没挂驱动视频"); if (JOBS && state.jobIds[seg.id]) JOBS.fail(state.jobIds[seg.id], "本段没挂驱动视频（批量跳过）"); badN += 1; continue; }
      render();
      // 每段独立 ctrl：队列页按段停止只掐本段继续跑下一段；「停止生成」/整批停止才断全批
      const segCtrl = new AbortController();
      segCtrl.signal._msCtrl = segCtrl;
      const onMaster = () => segCtrl.abort();
      state.abort.signal.addEventListener("abort", onMaster, { once: true });
      try {
        await generateSeg(seg, segCtrl.signal);
        okN += 1;
      } catch (e) {
        badN += 1;
        if (e && (e.name === "AbortError" || /已停止/.test(String((e && e.message) || "")))) {
          note2(seg, "", "已停止"); // 记一行台账（stopped 不再自带日志）
          endJob(seg, null, true);
          if (state.abort.signal.aborted) break; // 整批停止
        } else {
          note2(seg, "bad", "失败：" + errText(e));
          endJob(seg, e);
        }
      } finally {
        state.abort.signal.removeEventListener("abort", onMaster);
      }
    }
    // 停止/异常收尾：仍未跑的排队任务标「已停止」，别留永久排队假状态
    if (JOBS) {
      for (const seg of targets) {
        const jid = state.jobIds[seg.id];
        const job = jid ? JOBS.get(jid) : null;
        if (job && (job.status === "queued" || job.status === "running")) JOBS.stopped(jid, "批量已结束，本段未跑");
      }
    }
    state.abort = null;
    toast(`批量结束：成功 ${okN}，失败/跳过 ${badN}`, badN > 0);
    render();
  }

  /* ================= 启动 ================= */
  // 顶栏文本 API 徽标（同 story 页 refreshApiChip 口径）：显配置名 + 模型 + 就绪点
  function refreshApiChip() {
    if (!apiChip || !apiLabel) return;
    if (!GEN || typeof GEN.previewConfig !== "function") {
      apiChip.className = "api-chip is-error";
      apiLabel.textContent = "生成层未加载";
      return;
    }
    const info = GEN.previewConfig();
    apiChip.className = "api-chip " + (info.ready ? "is-ready" : "is-error");
    apiLabel.textContent = info.ready
      ? `文本 API：${info.name}${info.model ? " · " + info.model : ""}`
      : "文本 API 未就绪：" + (info.missing[0] || "请到设置·API设置配置");
  }

  async function boot() {
    if (!MAP || !DATA || !AUD || !RENDER || !FS) {
      body.replaceChildren(el("p", "err", "依赖模块没加载全（motion-map/motion-data/motion-audio/story-fs/story-render），刷新试试"));
      return;
    }
    refreshApiChip();
    try { state.skeletonId = localStorage.getItem(LS.skeleton) || ""; } catch (_) {}
    try { const bt = localStorage.getItem(LS.bgtier); state.bgTier = BG_TIERS[bt] ? bt : BG_TIER_DEFAULT; } catch (_) {}

    await loadProjects();
    await refreshWorks();

    // 工作流/模板列表后台加载，不拦首屏：comfyVideoWorkflows 逐个读 ComfyUI 工作流文件，
    // 后端慢/没起时 await 会让页面空白到扫描超时（点「重新扫描」才出来）。
    // 失效判定已有 tplsLoaded/wfList 非空前置，晚到不会抹掉已选。
    (async () => {
      if (IMG) { try { state.wfTpls = await IMG.wfTemplates(); state.tplsLoaded = true; } catch (_) {} }
      if (IMG && VID) {
        try {
          const cfg = IMG.comfyConfig();
          if (cfg.ready) state.wfList = await VID.comfyVideoWorkflows(cfg.profile);
        } catch (_) { /* 列表失败不拦看段地图 */ }
      }
    })();

    // 队列页点「重试」：本页已开着作品时经 storage 事件即时消费（没开则等打开时取走）
    window.addEventListener("storage", (e) => {
      if (!JOBS || e.key !== JOBS.LS.retry) return;
      if (state.view === "work" && state.cur) consumeRetries();
    });
  }

  apiChip?.addEventListener("click", () => {
    window.open("../canvas/settings.html", "_blank", "noopener");
  });
  window.addEventListener("storage", (e) => {
    if (e.key === "manshiguang:canvas-text-api-profiles") refreshApiChip();
  });

  window.addEventListener("beforeunload", (e) => {
    if (state.dirty || state.busy.size) { e.preventDefault(); e.returnValue = ""; }
  });

  boot().catch((e) => {
    body.replaceChildren(el("p", "err", "启动失败：" + errText(e)));
  });
})();
