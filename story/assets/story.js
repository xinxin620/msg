(() => {
  "use strict";

  // 剧情导演台（参考桶老师 H3 导演台布局）：
  // 顶栏 = 项目下拉 + 刷新/删除；其下 = 01/02/03 阶段 tab（大卡）；右侧/下方 = 所选阶段功能面板。
  // 阶段：01 剧本创作（导入小说 + 小说转剧本 + 剧本渲染） 02 资产提炼与出图（视觉设定 + 生图提示词）
  // 03 分镜制作与出片（剧本转分镜 + H3 工作台）。生成复用画布文本 API 配置与 SKILL 骨架（story-gen.js），
  // 结果先进预览、确认「保存到本集」才写盘——等价 skills 确认卡门禁（视觉资产/图片提示词/H3 三 skill 有硬门禁，剧本 skill 没有，01 卡不提示）。
  // 一个授权目录 = 一部剧（方案①），文件约定不变。失败一律中文报错，不静默、不放假数据。

  const FS = window.__MS_STORY_FS__;
  const RENDER = window.__MS_STORY_RENDER__;
  const GEN = window.__MS_STORY_GEN__;
  const IMG = window.__MS_STORY_IMG__; // 出图层（story-img.js）：imageConfig / generateImage / resultToBlob
  const VID = window.__MS_STORY_VIDEO__; // 出片层（story-video.js）：generateVideo / comfyVideoWorkflows / generateVideoComfy

  const body = document.getElementById("storyBody");
  const topTitle = document.getElementById("topTitle");
  const backBtn = document.getElementById("backBtn");
  const toastEl = document.getElementById("storyToast");
  const apiChip = document.getElementById("apiChip");
  const apiLabel = document.getElementById("apiLabel");
  const wfModal = document.getElementById("wfModal");
  const wfBody = document.getElementById("wfBody");
  const wfCloseBtn = document.getElementById("wfClose");
  const wfClearBtn = document.getElementById("wfClear");
  // #wfModal 由 02/03 共用：owner 标记当前是谁的面板（"img"/"video"），清除钮与重绘据此路由。
  let wfModalOwner = null;
  let wfModalCtl = null; // { clear } —— 当前 owner 的「清除覆写」闭包

  const PHASES = [
    { id: "script", num: "01", label: "剧本创作与规范", desc: "导入原文 · 小说转剧本" },
    { id: "assets", num: "02", label: "资产提炼与出图", desc: "视觉设定 · 生图提示词" },
    { id: "board", num: "03", label: "分镜制作与出片", desc: "H3 分镜工作台" },
  ];

  /* ===== 项目模式（flow＝一站式默认，manual＝手动模式：自备剧本/图，只走手动路径）=====
     mode 存项目注册表条目（story:projects）；缺省（老卡 / 扫盘新建）＝"flow"。
     只切界面显示哪些阶段/视图/生成卡，磁盘文件一个不动，建好后可随时切。 */
  const PROJECT_MODES = [
    { id: "flow",   badge: "一站式", title: "一站式",   desc: "三阶段全流程：导入小说 → AI 提资产与出图 → 剧本转分镜出片" },
    { id: "manual", badge: "手动",   title: "手动模式", desc: "自备剧本与图：只留生图提示词 · 资产确认台（手动上传）· 手动出片" },
  ];
  function projectMode(project) {
    return project?.mode === "manual" ? "manual" : "flow";
  }
  function currentMode() {
    return projectMode(state.projects.find((p) => p.token === state.token));
  }
  const isManualMode = () => currentMode() === "manual";
  // 手动模式各阶段保留的视图 render 键（缺省＝全保留）。
  const MANUAL_VIEWS = { assets: ["prompts", "confirm"], board: ["videoManual"] };
  function activePhases() {
    return isManualMode() ? PHASES.filter((p) => p.id !== "script") : PHASES;
  }
  function activeViews(phaseId) {
    const all = PHASE_VIEWS[phaseId] || [];
    const keep = isManualMode() ? MANUAL_VIEWS[phaseId] : null;
    return keep ? all.filter((v) => keep.includes(v.render)) : all;
  }

  // 单次输出上限默认值：网关不传 max_tokens 时常见只给 1~4K，整集剧本必被截断。
  const GEN_MAX_TOKENS_DEFAULT = 32000;
  // 03 剧本转分镜单独 64K：整集 9 单元实测 ≈23K token，思考模型再吃 2~5K，
  // 32K 下整篇档实测会把中段单元拦腰截断（EP001-007 即受害者）。
  const GEN_MAX_TOKENS_BOARD = 65536;

  /* ---- 四类资产页签（生图提示词卡）：每类确认项不同（视图/背景选项与默认档各按 skill 确认卡），
     生成结果分段写回同一份 资产生图提示词.md（`# <heading>` 一级标题）。
     ratio：该视图档出图比例（确认台读同一份规格时用）。 ---- */
  const BG_COMMON = [
    { value: "white", label: "纯白", brief: "纯白棚拍" },
    { value: "gray", label: "中灰", brief: "中灰棚拍" },
    { value: "green", label: "绿幕", brief: "绿幕" },
  ];
  const ASSET_TYPES = [
    {
      id: "char", label: "人物", heading: "人物类", group: "人物与造型（CHAR- 人物 / LOOK- 造型变体）",
      template: "builtin-image-prompt-char",
      idRe: /^IMG-(CHAR|LOOK)/, headRe: /^人物/,
      viewDef: "quad",
      views: [
        { value: "single", label: "9:16 单视图", ratio: "9:16", brief: "9:16 单视图（大头脸部特写或正面全身）" },
        { value: "triple", label: "16:9 三视图", ratio: "16:9", brief: "16:9 三视图（左侧大幅半身特写占 50% 画面宽度并占满高度，右侧正面全身＋背面全身均分剩余宽度）" },
        { value: "quad", label: "16:9 四视图", ratio: "16:9", brief: "16:9 四视图（左侧大幅半身特写占 45%，右侧正面全身＋90度侧面全身＋背面全身均分剩余宽度）" },
        { value: "grid2x2", label: "9:16 2×2 四宫格", ratio: "9:16", brief: "9:16 竖屏 2×2 四宫格（四格等大均分、细白线分隔）：左上正面面部大特写、右上正面全身、左下全身背面、右下侧面全身；三格全身身高约格高 85%、上下留 7%、左右 ≥15% 不贴边；真实成人约 7 头身、不拉长；四格同一人" },
      ],
      bgs: [
        ...BG_COMMON,
        { value: "light-gray", label: "纯净浅灰（四宫格）", brief: "纯净浅灰棚拍，2×2 细白线分隔、不画框不加装饰" },
      ], bgDef: "white",
      viewNote: "2×2 四宫格：四格等大、细白线只切格不画框；三格全身视图大小一致、头顶与脚底对齐、完整露出鞋子、头顶不裁切；四格五官/发型/服装配色完全统一；禁止文字/标注箭头/尺寸标记；柔和均匀棚拍漫射光。",
    },
    {
      id: "creature", label: "生物", heading: "生物类", group: "生物（CREA-）",
      template: "builtin-image-prompt-creature",
      idRe: /^IMG-CREA/, headRe: /^生物/,
      viewDef: "triple",
      views: [
        { value: "triple", label: "16:9 三视图", ratio: "16:9", brief: "16:9 三视图（左侧头部特写占 50% 画面宽度并占满高度，右侧正面全身＋背面全身均分剩余宽度，横向细黑分割线）" },
        { value: "quad", label: "16:9 四视图", ratio: "16:9", brief: "16:9 四视图（左侧头部特写占 45%，右侧正面全身＋90度侧面全身＋背面全身均分剩余宽度，横向细黑分割线）" },
      ],
      bgs: BG_COMMON, bgDef: "white",
      viewNote: "静止站姿，毛发斑纹/形体/配色完全统一；全身视图大小一致、头顶与脚底对齐、完整露出四肢末端，头顶不裁切；重点锁定五官/耳朵/尾巴。",
    },
    {
      id: "location", label: "场景", heading: "场类别", group: "地点与视图（LOC-）",
      template: "builtin-image-prompt-location",
      idRe: /^IMG-LOC/, headRe: /^(地点|场景|场)/,
      viewDef: "board",
      views: [
        { value: "single", label: "A 单张定调全景", ratio: "16:9", brief: "A：单张定调全景，16:9，无分格" },
        { value: "board", label: "B 机位组合板", ratio: "16:9", brief: "B：机位组合板，16:9 横向 2~3 格细黑分割线（主视角全景＋反打视角＋局部特写）" },
        { value: "grid5", label: "C 五格网格", ratio: "16:9", brief: "C：16:9 横向 5 格（大全景/入口正面/核心特写/侧向俯视/细节材质）" },
        { value: "grid6", label: "D 六格概念板", ratio: "16:9", brief: "D：16:9 上 2 大横格＋下 4 小方格（G01-G05 空间机位＋G06 色板）" },
        { value: "ortho", label: "E 正交推导板", ratio: "16:9", brief: "E：16:9 横向多格，从一张成图/截帧反推同一空间的多个正交视角（俯视平面＋两个以上立面方向）" },
      ],
      bgs: [
        { value: "native", label: "原生环境", brief: "原生场景环境（内景人工照明柔和漫反射；外景自然天光明确主太阳方向）" },
        { value: "green", label: "绿幕", brief: "绿幕" },
      ], bgDef: "native",
      viewNote: "同空间不同机位，不是物体旋转三视图；空场景不带人物。",
    },
    {
      id: "prop", label: "道具", heading: "道具类", group: "道具与状态（PROP-）",
      template: "builtin-image-prompt-prop",
      idRe: /^IMG-PROP/, headRe: /^道具/,
      viewDef: "triple",
      views: [
        { value: "single", label: "9:16 单视图", ratio: "9:16", brief: "9:16 单视图（正面图，适合长条道具）" },
        { value: "double", label: "16:9 双视图", ratio: "16:9", brief: "16:9 双视图（正面＋侧面，适合扁平物件，横向细黑分割线）" },
        { value: "triple", label: "16:9 三视图", ratio: "16:9", brief: "16:9 三视图（正面＋侧面＋背面，横向细黑分割线）" },
        { value: "quad", label: "16:9 四视图", ratio: "16:9", brief: "16:9 四视图（正面＋侧面＋背面＋俯视，立体可旋转，横向细黑分割线）" },
      ],
      bgs: BG_COMMON, bgDef: "white",
      viewNote: "同一道具材质/颜色/造型完全统一；均匀柔光，无剧烈明暗变化。",
    },
  ];
  // IMG 条目归类型：先按 ID 前缀，再看条目所在 `# X类` 分段；都认不出→null（未分类）。
  function classifyAssetItem(item) {
    const byId = ASSET_TYPES.find((t) => t.idRe.test(String(item.id || "")));
    if (byId) return byId;
    const sec = String(item.section || "").trim();
    return sec ? ASSET_TYPES.find((t) => t.headRe.test(sec)) || null : null;
  }

  /* ---- 资产启用/禁用：一张 sidecar 存被禁 ID，各 tab/各档各管一段 ---- */
  // 启用/禁用切换按钮：各档各管一段、互不联动，一律精确匹配自身 ID。
  // scope="visual"＝禁用只作用于「生图提示词文本生成」（过滤喂 AI 的 视觉设定.md）；
  // scope="prompts"＝禁用只作用于「资产确认台出图」（该条不进确认台）；
  // scope="export"＝禁用只作用于「03 出片」（不进 03 选资产/自动匹配、已挂槽位不投喂）。
  function assetToggleBtn(epName, item, disabled, reload, scope) {
    const id = item.id;
    let off = disabled.has(id);
    const exportScope = scope === "export";
    const label = () => (exportScope ? (off ? "启用出片" : "禁用出片") : (off ? "启用" : "禁用"));
    const tip = () => (scope === "visual"
      ? (off
        ? "重新启用：跑「生图提示词」文本生成时，这条会重新喂给 AI"
        : "禁用：跑「生图提示词」文本生成时，这条不喂给 AI（不影响确认台出图）")
      : exportScope
        ? (off
          ? "重新启用：这条资产回到「03 出片」参与参考图/挂图"
          : "禁用出片：这条资产不进「03 出片」（不自动匹配、不出现在选资产下拉、已挂槽位不投喂）。与生图提示词禁用无关，不影响本卡出图。")
        : (off
          ? "重新启用：这条资产回到「资产确认台」参与出图"
          : "禁用：这条资产不进「资产确认台」、不参与批量出图（已生成的图不删）"));
    const btn = el("button",
      (exportScope ? "btn-ghost confirm-export-toggle" : "pi-act pi-toggle") + (off ? " is-off" : ""), label());
    btn.type = "button";
    btn.title = tip();
    btn.addEventListener("click", async (event) => {
      event.stopPropagation(); // 别触发 head 的展开/收起
      btn.disabled = true;
      try {
        await toggleDisabledAsset(epName, id, disabled, exportScope ? DISABLED_EXPORT_FILE : DISABLED_ASSETS_FILE);
        // 内存集合与按钮态就地同步（export 档不重渲，下次点击要读到新 off）。
        if (off) disabled.delete(id); else disabled.add(id);
        off = !off;
        if (exportScope) {
          // 禁用出片不改卡片构成（不隐藏/不移位）＝就地更新，绝不 loadView 整板重渲（整板重建缩略图异步重读＝闪烁）。
          btn.classList.toggle("is-off", off);
          btn.textContent = label();
          btn.title = tip();
          btn.disabled = false;
          reload(off);
        } else {
          reload();
        }
      } catch (error) {
        toast("切换失败：" + (error?.message || error), true);
        btn.disabled = false;
      }
    });
    return btn;
  }

  const GEN_TASKS = {
    script: [
      { label: "小说转剧本", input: "原文.md", inputs: ["原文.md"], output: "剧本.md", template: "builtin-screenplay" },
    ],
    assets: [
      { label: "资产提取（视觉设定）", input: "剧本.md", inputs: ["剧本.md"], output: "视觉设定.md", template: "builtin-visual-assets", skillGate: true },
      { label: "资产生图提示词", input: "视觉设定.md", inputs: ["视觉设定.md", "剧本.md"], inputFallback: "剧本.md", output: "资产生图提示词.md", template: "builtin-image-prompt", spec: "image", skillGate: true, types: ASSET_TYPES, filterVisualDisabled: true },
    ],
    board: [
      // continueMode：卡上加「整篇（覆盖） / 追加·剧本 / 追加·灵感」模式开关。整篇＝读输入文件、覆盖保存；
      // 追加＝读输出文件尾部当前文（输入文件当剧本逐场往后推）、可传图、追加保存。
      // inputs：输入白名单——分镜只吃剧本/原文，绝不列 生图提示词·自己产出的 H3分镜.md。
      // reference＋refInputs：参考框单列一份白名单（视觉设定.md + 资产生图提示词.md），
      // 视觉设定给文字定义，生图提示词给 IMG-ID（配「附带已采用图」开关让模型看图写分镜）。
      // attachAdopted：卡上多一颗「附带已采用图」开关，把 02 确认台的采用图随请求发给视觉模型。
      // injectVoice：保存分镜前按每单元主体映射的 IMG-ID 现查 02 音色绑定，注入「- 参考音色：」行（绑了才写、解绑自动删）。
      { label: "剧本转分镜", input: "剧本.md", inputs: ["剧本.md", "原文.md"], reference: "视觉设定.md", refInputs: ["视觉设定.md", "资产生图提示词.md"], output: "H3分镜.md", template: "builtin-h3-storyboard", skillGate: true, continueMode: true, continueTemplate: "builtin-h3-continue", attachAdopted: true, injectVoice: true },
    ],
  };

  // 出图规格（执行 skill 的《资产生图参数确认卡》确认项）：下拉选定，直接拼进生成输入。
  // 平台/风格/密度/语言四类共享；「比例与视图」「背景色」按类型页签各有一套（见 ASSET_TYPES）。
  const SPEC_GROUPS = {
    image: [
      {
        key: "platform",
        label: "生图平台",
        def: "any",
        options: [
          { value: "any", label: "通用", brief: "通用（不写平台专有语法）" },
          { value: "jimeng", label: "即梦", brief: "即梦" },
          { value: "gpt", label: "gpt", brief: "gpt（GPT-Image）" },
          { value: "banana", label: "香蕉", brief: "香蕉（Nano Banana）" },
          { value: "zimage", label: "z-image_tubo", brief: "z-image_tubo" },
          { value: "qwen", label: "千问2.1-image", brief: "千问2.1-image" },
          { value: "moss", label: "moss", brief: "moss" },
          { value: "h3gen", label: "h3生图", brief: "h3生图" },
          { value: "mj", label: "Midjourney v6", brief: "Midjourney v6（英文词序优先）" },
        ],
      },
      {
        key: "style",
        label: "画面风格",
        def: "project",
        options: [
          { value: "project", label: "随视觉设定", brief: "跟随《视觉设定.md》的项目视觉方向，不另行指定" },
          { value: "anime", label: "2D二次元", brief: "2D二次元" },
          { value: "guofeng3d", label: "3D国风", brief: "3D国风" },
          { value: "realcg", label: "写实CG", brief: "写实CG" },
          { value: "cyber", label: "赛博朋克", brief: "赛博朋克" },
          { value: "semi", label: "写实偏半写实", brief: "写实偏半写实、柔和自然光、日常向插画质感（非厚涂、非概念设计、非动漫）" },
        ],
      },
      {
        key: "density",
        label: "细节密度",
        def: "standard",
        options: [
          { value: "skeleton", label: "骨架级", brief: "骨架级（远景识别/群演，只写最小识别锚点）" },
          { value: "standard", label: "标准级", brief: "标准级（默认，锚点＋关键材质）" },
          { value: "lock", label: "定妆级", brief: "定妆级（主角/跨集锁脸，逐件写到材质与五金）" },
        ],
      },
      {
        key: "language",
        label: "提示词语言",
        def: "en",
        options: [
          { value: "pure", label: "纯英文", brief: "纯英文：可复制正文只出一段英文，不写中文对照段；人物/场景用《视觉设定.md》的英文画面代称点名" },
          { value: "en", label: "中英结合（英文为主）", brief: "中英结合、英文为主：可复制正文写两段——第 1 段整段英文（出图喂这段），空一行，第 2 段整段中文逐句对照（给人看的，不参与出图）；中文段不是摘要，不得只翻前几句，也不做中英逐词括注" },
          { value: "zh", label: "纯中文", brief: "纯中文：可复制正文只出一段中文，不写英文段，正文不出现英文术语" },
        ],
      },
    ],
  };
  // 某类型的完整规格组（顺序贴 skill 确认卡）：平台 → 视图 → 风格 → 密度 → 背景 → 语言。
  function typeSpecGroups(type) {
    const g = SPEC_GROUPS.image;
    return [
      g[0],
      { key: "view", label: "比例与视图", def: type.viewDef, options: type.views },
      g[1],
      g[2],
      { key: "background", label: "背景色", def: type.bgDef, options: type.bgs },
      g[3],
    ];
  }
  function typeSpecNote(type) {
    return "本页签只出「" + type.group + "」条目；视图/背景按确认卡的「" + type.label + "」表。"
      + (type.viewNote || "") + " 保存只替换 资产生图提示词.md 的「" + type.heading + "」段，其它类型不受影响。";
  }
  const SPEC_KEY = "manshiguang:story:spec-image";
  const ASSETS_MODE_KEY = "manshiguang:story:assets-mode"; // 02 合并卡档位："visual" | "prompts"
  let specSaved = {};
  try { specSaved = JSON.parse(localStorage.getItem(SPEC_KEY) || "{}") || {}; } catch (_) { specSaved = {}; }
  // 记住的档位若不在当前选项里（如语言旧值 "mix"＝已取消的「中英结合中文为主」），
  // buildSpecPicker 会校验后退回 def，无需迁移。

  const PHASE_VIEWS = {
    script: [
      { name: "原文.md", render: "raw", label: "原文" },
      { name: "剧本.md", render: "screenplay", label: "本集剧本" },
    ],
    assets: [
      { name: "视觉设定.md", render: "visual", label: "视觉设定" },
      { name: "资产生图提示词.md", render: "prompts", label: "生图提示词" },
      { name: "资产确认台", render: "confirm", label: "资产确认台" }, // 非文件 tab：出图 + 采用，数据源是 资产生图提示词.md 的 IMG 条目（name 仅作 tab 标识，非磁盘文件）
    ],
    board: [
      { name: "H3分镜.md", render: "h3", label: "H3 分镜工作台" },
      { name: "出片", render: "video", label: "出片" }, // 非文件 tab：把每个 H3-UNIT 出成视频，数据源是 H3分镜.md 的单元
      { name: "手动出片", render: "videoManual", label: "手动出片" }, // 非文件 tab：自建单元逐幕出片，数据源是 手动分镜.md（H3 块格式，卡片全靠「＋ 新增单元」）
    ],
  };

  const EP_FILE_NAMES = ["原文.md", "剧本.md", "视觉设定.md", "资产生图提示词.md", "H3分镜.md"];
  // 非文件 tab（数据源是别的文件、或纯派生）：不打「· 缺」、不走文件读取路径。confirm=02 资产确认台，video=03 出片，videoManual=03 手动出片。
  const isNonFileView = (render) => render === "confirm" || render === "video" || render === "videoManual";
  // 「追加·剧本」档的「不读输入」哨兵值：选它＝不按剧本逐场推，纯按本段灵感/图片写全新单元。
  const FREE_INPUT = "__free__";

  const state = {
    token: "",
    projectName: "",
    projects: [],
    hasRoot: false, // 一级根是否已授权（boot 缓存，addProject 同步读）
    sub: FS ? FS.STORY_SUBDIR : "导演台", // 根内项目层（boot 缓存；塌陷＝""，文案用）
    episodes: [], // [{ name, files:Set }]
    activeEp: "",
    phase: "script",
    activeView: "", // 阶段内多视图时的当前文件名
    gridSize: "standard", // 项目网格尺寸：compact/standard/large
  };

  const GRID_SIZE_KEY = "manshiguang:story:grid-size";
  const GRID_SIZES = [
    { id: "compact", label: "紧凑", title: "6 列小卡" },
    { id: "standard", label: "标准", title: "5 列中卡" },
    { id: "large", label: "放大", title: "4 列大卡" },
  ];
  try {
    const saved = localStorage.getItem(GRID_SIZE_KEY);
    if (saved && GRID_SIZES.some((s) => s.id === saved)) state.gridSize = saved;
  } catch (_) { /* 隐私模式读不到用默认 */ }

  // 每个项目记住最后选中的集（重进项目时恢复，别再总被打回最新集）。
  const ACTIVE_EP_KEY = (token) => "manshiguang:story:active-ep:" + token;
  function rememberActiveEp(epName) {
    if (!state.token || !epName) return;
    try { localStorage.setItem(ACTIVE_EP_KEY(state.token), epName); } catch (_) {}
  }
  function readRememberedEp() {
    if (!state.token) return "";
    try { return localStorage.getItem(ACTIVE_EP_KEY(state.token)) || ""; } catch (_) { return ""; }
  }

  const escapeHtml = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );

  function el(tag, cls, html) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (html != null) node.innerHTML = html;
    return node;
  }

  /* ---- 自绘下拉（替换原生 <select>：系统弹出层 CSS 管不到，样式丑） ----
     API 贴近 select：combo.value 读写、combo.setOptions(list)、combo.onChange(fn)、
     combo.disabled、combo.hasOption(v)。面板挂在 control 内、position:fixed，
     既逃出 .story-body 的 overflow 裁剪，又随 control 被 renderDesk 移除而自动回收。 */
  let openCombo = null;
  function closeCombo() { if (openCombo) openCombo.setOpen(false); }
  document.addEventListener("pointerdown", (e) => { if (openCombo && !openCombo.el.contains(e.target)) closeCombo(); }, true);
  window.addEventListener("resize", closeCombo);
  // 页面滚动会让 fixed 面板脱离按钮，要关；但面板自身滚动必须放过——
  // 旧版无条件关，列表一多滚一下轮子面板就消失，看着像「不能滚动」。
  window.addEventListener("scroll", (e) => {
    if (!openCombo) return;
    if (openCombo.el.contains(e.target)) return;
    closeCombo();
  }, true);

  function comboSelect(opts) {
    const control = el("div", "combo");
    const btn = el("button", "combo-btn");
    btn.type = "button";
    const labelEl = el("span", "combo-label");
    const chev = el("span", "combo-chevron", '<svg class="icon" aria-hidden="true"><use href="#s-icon-chevron"></use></svg>');
    btn.append(labelEl, chev);
    const list = el("div", "combo-list");
    list.setAttribute("role", "listbox");
    list.hidden = true;
    control.append(btn, list);

    let items = (opts || []).slice();
    let value = items.length ? items[0].value : "";
    const handlers = [];

    const current = () => items.find((it) => it.value === value);
    function renderLabel() {
      const found = current();
      labelEl.textContent = found ? found.label : "—";
      btn.title = (found && found.title) || "";
    }
    function renderList() {
      list.replaceChildren();
      let lastGroup = null;
      items.forEach((it) => {
        const g = it.group || null;
        if (g !== lastGroup) {
          lastGroup = g;
          if (g) list.appendChild(el("div", "combo-grp", g));
        }
        const row = el("button", "combo-opt" + (it.value === value ? " is-active" : ""));
        row.type = "button";
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", it.value === value ? "true" : "false");
        if (it.title) row.title = it.title;
        const labelSpan = el("span", "co-label");
        labelSpan.textContent = it.label;
        row.appendChild(labelSpan);
        row.addEventListener("click", () => { setValue(it.value); api.setOpen(false); });
        list.appendChild(row);
      });
    }
    function position() {
      const r = btn.getBoundingClientRect();
      list.style.left = r.left + "px";
      list.style.minWidth = r.width + "px";
      const below = window.innerHeight - r.bottom - 12;
      const above = r.top - 12;
      const up = below < 200 && r.top > below;
      // max-height 按实际展开方向的可用空间算：写死 320 时，卡片靠窗口底部
      // 面板会伸出屏幕，出屏那截既滚不到也点不着，看着就是「滚不动」。
      list.style.maxHeight = Math.min(320, Math.max(120, up ? above : below)) + "px";
      if (up) {
        list.classList.add("is-up");
        list.style.top = "auto";
        list.style.bottom = window.innerHeight - r.top + 6 + "px";
      } else {
        list.classList.remove("is-up");
        list.style.top = r.bottom + 6 + "px";
        list.style.bottom = "auto";
      }
    }
    function setValue(v) {
      if (v === value) return;
      value = v;
      renderLabel();
      handlers.forEach((fn) => fn(v));
    }

    btn.addEventListener("click", () => {
      if (api.disabled) return;
      if (!list.hidden) { api.setOpen(false); return; }
      closeCombo();
      renderList();
      position();
      list.hidden = false;
      control.classList.add("is-open");
      openCombo = api;
    });
    btn.addEventListener("keydown", (e) => {
      if (api.disabled) return;
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") { e.preventDefault(); if (list.hidden) btn.click(); }
      else if (e.key === "Escape") { api.setOpen(false); }
    });

    const api = {
      el: control,
      get value() { return value; },
      set value(v) { setValue(v); renderLabel(); },
      get disabled() { return control.classList.contains("is-disabled"); },
      set disabled(v) { control.classList.toggle("is-disabled", !!v); btn.setAttribute("aria-disabled", !!v); },
      set title(v) { if (v) btn.title = v; else renderLabel(); },
      setOpen(v) {
        if (v) { btn.click(); return; }
        list.hidden = true;
        control.classList.remove("is-open");
        if (openCombo === api) openCombo = null;
      },
      setOptions(next) {
        items = (next || []).slice();
        if (!items.some((it) => it.value === value)) value = items.length ? items[0].value : "";
        renderLabel();
        if (!list.hidden) renderList();
      },
      hasOption(v) { return items.some((it) => it.value === v); },
      onChange(fn) { handlers.push(fn); },
    };
    renderLabel();
    return api;
  }

  let toastTimer;
  function toast(message, isError = false) {
    toastEl.textContent = message;
    toastEl.hidden = false;
    toastEl.classList.toggle("is-error", !!isError);
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => { toastEl.hidden = true; }, isError ? 6000 : 3200);
    // 错误级并入台账（队列页「日志」筛选回看）；登记层没载/写失败都静默，绝不影响本页
    if (isError && window.__MS_TASK_JOBS__) { try { window.__MS_TASK_JOBS__.logError("story", message, { work: state.projectName || "" }); } catch (_) {} }
  }

  function refreshApiChip() {
    if (!apiChip) return;
    if (!GEN) { apiChip.className = "api-chip is-error"; apiLabel.textContent = "生成层未加载"; return; }
    const info = GEN.previewConfig();
    apiChip.className = "api-chip " + (info.ready ? "is-ready" : "is-error");
    apiLabel.textContent = info.ready
      ? `文本 API：${info.name}${info.model ? " · " + info.model : ""}`
      : "文本 API 未就绪：" + (info.missing[0] || "请到设置·API设置配置");
  }

  function currentEpisode() {
    return state.episodes.find((ep) => ep.name === state.activeEp) || null;
  }

  function nextEpName() {
    let max = 0;
    state.episodes.forEach((ep) => {
      const m = /^EP(\d+)/i.exec(ep.name);
      if (m) max = Math.max(max, parseInt(m[1], 10));
    });
    return "EP" + String(max + 1).padStart(3, "0");
  }

  /* ===== 顶栏：项目下拉 + 操作 ===== */
  function projectSelect() {
    const items = [{ value: "__none", label: state.projects.length ? "— 请选择项目 —" : "— 还没有项目 —" }];
    state.projects.forEach((p) => {
      const dir = dirNameOf(p.token);
      const label = p.name || "未命名项目";
      // 卡片显示名与磁盘文件夹名不一致（改过名/复制过）时，括号补出实际指向；手动模式补标。
      const suffix = (dir && dir !== label ? `（指向 ${dir}）` : "") + (projectMode(p) === "manual" ? " · 手动" : "");
      items.push({ value: p.token, label: label + suffix, title: dir ? `磁盘文件夹：${dir}` : "" });
    });
    const combo = comboSelect(items);
    combo.value = state.token || "__none";
    return combo;
  }

  async function renderDesk() {
    backBtn.hidden = true;
    topTitle.textContent = "剧情导演台";
    refreshApiChip();
    body.replaceChildren();

    const bar = el("div", "desk-bar");
    const sel = projectSelect();
    sel.onChange(async (v) => {
      if (v === "__none") {
        state.token = "";
        state.projectName = "";
        state.episodes = [];
        state.activeEp = "";
        renderDesk();
        return;
      }
      const project = state.projects.find((p) => p.token === v);
      await loadProject(v, project?.name || "");
    });
    bar.appendChild(el("span", "db-label", "项目"));
    bar.appendChild(sel.el);

    // 模式徽标（当前项目）＝切换入口：点开弹框（预选当前值），只切界面不动文件。
    const mode = currentMode();
    const modeBtn = el("button", "db-mode-chip is-" + mode);
    modeBtn.type = "button";
    modeBtn.hidden = !state.token;
    modeBtn.innerHTML = (PROJECT_MODES.find((m) => m.id === mode) || PROJECT_MODES[0]).badge;
    modeBtn.title = "项目模式：" + (PROJECT_MODES.find((m) => m.id === mode) || PROJECT_MODES[0]).title
      + "（点击切换，只影响页面显示，不动磁盘文件）";
    modeBtn.addEventListener("click", async () => {
      const project = state.projects.find((p) => p.token === state.token);
      if (!project) return;
      const picked = await openProjectModeModal({ title: "切换项目模式", subtitle: "只切换页面显示哪些阶段与卡片，本项目的文件一个不动", mode: projectMode(project) });
      if (!picked || picked.mode === projectMode(project)) return;
      try {
        await FS.updateProject(project.token, { mode: picked.mode });
        await loadProjects();
        toast("已切换到「" + (PROJECT_MODES.find((m) => m.id === picked.mode) || {}).title + "」");
        renderDesk();
      } catch (error) {
        toast("切换失败：" + (error?.message || error), true);
      }
    });
    bar.appendChild(modeBtn);
    bar.appendChild(el("span", "db-spacer"));

    const refreshBtn = el("button", "btn-ghost db-btn", "刷新");
    refreshBtn.type = "button";
    refreshBtn.addEventListener("click", async () => {
      // 刷新＝重扫根目录（磁盘上新建的文件夹即项目，目录即项目模型）。
      // 点击链里先补一次根授权（重启后 queryPermission=prompt，request 只弹浏览器内
      // 「允许」确认条，不是系统选框），再扫——免用户去设置页重选。
      if (state.hasRoot || await hasRootRecord()) {
        try { await FS.requestRootPermission(); } catch (_) {}
        try { reportSync(await FS.syncRootProjects()); } catch (_) {}
      }
      await loadProjects();
      if (state.token) await loadProject(state.token, state.projectName, true);
      else renderDesk();
    });
    bar.appendChild(refreshBtn);

    // 添加项目唯一入口：与「删除项目」并排（下拉选项/空态卡/标题按钮都已撤掉）。
    const addBtn = el("button", "btn-ghost db-btn db-add", '<svg class="icon" aria-hidden="true"><use href="#s-icon-plus"></use></svg>添加项目');
    addBtn.type = "button";
    addBtn.addEventListener("click", async () => {
      if (await addProject()) renderDesk();
    });
    bar.appendChild(addBtn);

    const removeBtn = el("button", "btn-ghost db-btn db-remove", "删除项目");
    removeBtn.type = "button";
    removeBtn.hidden = !state.token;
    removeBtn.addEventListener("click", async () => {
      const project = state.projects.find((p) => p.token === state.token);
      if (!project) return;
      if (await deleteProject(project)) renderDesk();
    });
    bar.appendChild(removeBtn);
    body.appendChild(bar);

    if (!state.token) {
      renderEmptyState();
      return;
    }
    renderPhaseCards();
    renderEpRow();
    const panel = el("div", "panel");
    body.appendChild(panel);
    renderPhasePanel(panel);
  }

  // 「新模型」判据＝根记录存在（不要求权限已授）：重启后 queryPermission=prompt 也照常
  // 走根卡视图；真正读写时 story-fs 的 rootHandle 会在点击手势链里 requestPermission。
  async function hasRootRecord() {
    try { return !!(await FS.getRootRecord("story")?.handle); } catch (_) { return false; }
  }

  // syncRootProjects 结果统一播报：收录报名单，失败报人话（静默失败＝用户只能瞎猜）。
  // quietOk＝扫描成功但没新增时不弹 toast（后台重读链路用）。
  function reportSync(res, quietOk) {
    if (!res) return;
    if (res.added && res.added.length) { toast(`已收录根目录项目：${res.added.join("、")}`); return; }
    if (res.reason === "ok") { if (!quietOk) toast("已扫描根目录，没有新项目"); return; }
    const tips = {
      "no-record": "还没授权导演台根目录：设置→常用→剧情导演台存储目录→选择根目录",
      "bad-handle": "根目录授权记录已损坏，请到 设置→常用 重新选择根目录",
      "not-granted": "浏览器重启后需重新确认根目录授权：点顶栏「刷新」即可（只弹浏览器内『允许』条，不用重选目录）",
      "no-subdir": "当前根目录下没有「导演台」文件夹，请确认根选的是「漫时光」这一层（设置→常用可更换）",
    };
    toast(tips[res.reason] || `扫描根目录失败：${res.reason}`, true);
  }

  async function loadProjects() {
    projectStats.clear(); // 刷新/增删项目后重新统计
    try {
      state.projects = await FS.listProjects();
      // 已授根＝新模型：列表只认 root: 卡；旧 webdir 卡隐藏（磁盘数据不动，撤根即回来）。
      // 判据用「记录存在」而非权限已授：浏览器重启后 queryPermission 变 prompt，
      // 若按权限过滤会退回旧串门视图；点进 root: 卡时 story-fs 自己会 requestPermission 补授权。
      if (await hasRootRecord()) state.projects = state.projects.filter((p) => FS.domainOfToken(p.token) === "story");
      state.projects.sort((a, b) => (b.lastOpened || 0) - (a.lastOpened || 0));
      if (state.token && !state.projects.some((p) => p.token === state.token)) {
        state.token = ""; state.projectName = ""; state.episodes = [];
      }
    } catch (error) {
      state.projects = [];
      toast("项目列表读取失败：" + (error?.message || error), true);
    }
  }

  /* token 两种格式：
     - "webdir:<uuid>:<encodeURIComponent(文件夹名)>"：第三段＝授权时抓到的磁盘目录名
     - "root:<相对路径>"（阶段1 新增）：一级根下的相对路径，末段＝文件夹名
     卡片改名只动显示名，靠它永远能看出这张卡实际指向哪个文件夹。 */
  function dirNameOf(token) {
    const raw = String(token || "");
    if (raw.startsWith("root:")) {
      const segs = raw.slice(5).split("/").filter(Boolean);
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

  // 删除项目：root: 卡＝真删磁盘文件夹（不可恢复，confirm 说清连什么一起没）；
  // webdir 旧卡没有可寻父目录的句柄，维持「只移除卡片、文件保留」。返回是否已处理（要重刷）。
  async function deleteProject(project) {
    const label = project.name || dirNameOf(project.token) || "该项目";
    const forget = () => {
      if (state.token !== project.token) return;
      state.token = ""; state.projectName = ""; state.episodes = [];
    };
    try {
      if (FS.domainOfToken(project.token) === "story") {
        const dir = dirNameOf(project.token) || label;
        if (!window.confirm(`删除项目「${label}」＝把磁盘文件夹「${dir}」整个删掉（剧集/出图/成片全没），不可恢复。继续？`)) return false;
        await FS.removeRootProject(project.token);
        forget();
        try { localStorage.removeItem(ACTIVE_EP_KEY(project.token)); } catch (_) {}
        await loadProjects();
        toast(`已删除项目「${label}」及其文件夹`);
      } else {
        if (!window.confirm(`从导演台移除「${label}」？本地文件不会被删除，可再次添加。`)) return false;
        await FS.removeProject(project.token);
        forget();
        await loadProjects();
        toast("已移除项目卡（本地文件保留）");
      }
      return true;
    } catch (error) {
      toast((FS.domainOfToken(project.token) === "story" ? "删除" : "移除") + "失败：" + (error?.message || error), true);
      return false;
    }
  }

  function renderEmptyState() {
    const intro = el("div", "desk-intro");
    if (!state.projects.length) {
      intro.appendChild(
        el("div", "pc-empty", '<svg class="icon" aria-hidden="true"><use href="#s-icon-folder"></use></svg><strong>还没有项目</strong>点右上「＋ 添加项目」选择存放 剧集/EPxxx/ 的本地目录（空目录也行，导入小说会自动建）。'),
      );
      body.appendChild(intro);
      return;
    }
    const head = el("div", "desk-intro-head");
    const dhText = el("div", "dh-text");
    dhText.appendChild(el("h2", null, "选择一个项目继续"));
    const where = state.hasRoot && !state.sub ? "根目录本身" : `根目录「${state.sub}\\」`;
    dhText.appendChild(el("p", null, state.hasRoot ? `项目＝${where}下的文件夹，新建后点「刷新」即收录；或点「＋ 添加项目」填名建夹。` : `或点右上「＋ 添加项目」授权根目录；项目＝${where}里的文件夹。`));
    head.appendChild(dhText);


    // 网格尺寸切换（参考姿势库）：紧凑/标准/放大，选档记进 localStorage。
    const sizeBar = el("div", "grid-size-bar");
    GRID_SIZES.forEach((sz) => {
      const btn = el("button", "grid-size-btn" + (sz.id === state.gridSize ? " is-active" : ""), sz.label);
      btn.type = "button";
      btn.title = sz.title;
      btn.dataset.size = sz.id;
      btn.addEventListener("click", () => {
        if (sz.id === state.gridSize) return;
        state.gridSize = sz.id;
        try { localStorage.setItem(GRID_SIZE_KEY, sz.id); } catch (_) {}
        // 切档保持当前阅读位置（同姿势库 renderGrid(false)）：renderDesk 重建 DOM
        // 会把滚动清零，这里记下 body.scrollTop 渲完再恢复。
        const keepTop = body.scrollTop;
        renderDesk();
        body.scrollTop = keepTop;
      });
      sizeBar.appendChild(btn);
    });
    head.appendChild(sizeBar);
    intro.appendChild(head);

    const grid = el("div", "project-grid grid-" + state.gridSize);
    const statJobs = [];
    state.projects.forEach((project) => {
      // 卡片是 div[role=button]：里面要放编辑/复制/删除按钮，button 套 button 非法。
      const card = el("div", "project-card pc-rich");
      card.setAttribute("role", "button");
      card.tabIndex = 0;
      const open = () => loadProject(project.token, project.name || "");
      card.addEventListener("click", open);
      card.addEventListener("keydown", (event) => {
        if (event.target !== card) return;
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); }
      });
      const dirName = dirNameOf(project.token);
      const isRootCard = FS.domainOfToken(project.token) === "story";
      const pMode = PROJECT_MODES.find((m) => m.id === projectMode(project)) || PROJECT_MODES[0];
      card.innerHTML =
        '<div class="pc-top"><span class="pc-icon"><svg class="icon" aria-hidden="true"><use href="#s-icon-folder"></use></svg></span>' +
        `<span class="pc-name">${escapeHtml(project.name || "未命名项目")}</span>` +
        `<span class="pc-mode-badge is-${pMode.id}" title="项目模式：${escapeHtml(pMode.title)}">${escapeHtml(pMode.badge)}</span>` +
        '<span class="pc-actions">' +
        `<button type="button" class="pc-act pc-edit" title="${isRootCard ? "重命名（含磁盘文件夹）" : "重命名卡片（不改磁盘目录名）"}"><svg class="icon" aria-hidden="true"><use href="#s-icon-edit"></use></svg></button>` +
        (isRootCard ? "" : '<button type="button" class="pc-act pc-dup" title="复制项目卡（同一目录，不复制剧情文件）"><svg class="icon" aria-hidden="true"><use href="#s-icon-copy"></use></svg></button>') +
        `<button type="button" class="pc-act pc-del" title="${isRootCard ? "删除项目＝连磁盘文件夹一起删" : "从导演台移除（保留文件）"}"><svg class="icon" aria-hidden="true"><use href="#s-icon-trash"></use></svg></button>` +
        "</span></div>" +
        `<div class="pc-dir" title="这张卡指向磁盘上的文件夹：${escapeHtml(dirName)}">` +
        '<svg class="icon" aria-hidden="true"><use href="#s-icon-folder"></use></svg>' +
        `<span>指向文件夹 ${escapeHtml(dirName || "未知")}</span></div>` +
        '<div class="pc-stats"><span class="pc-badge">统计中…</span></div>';
      const stop = (fn) => (event) => { event.stopPropagation(); fn(event); };
      card.querySelector(".pc-edit").addEventListener("click", stop(async () => {
        const input = window.prompt(`重命名项目「${project.name || "未命名项目"}」：`, project.name || "");
        if (input == null) return;
        const name = input.trim();
        if (!name || name === project.name) return;
        try {
          const isRoot = FS.domainOfToken(project.token) === "story";
          if (isRoot) {
            const moved = await FS.renameRootProject(project.token, name, () => {
              toast("浏览器不支持目录改名，正在复制迁移文件夹（大项目会慢，勿关闭页面）…");
            });
            if (state.token === project.token) {
              try { // 当前剧集记忆跟着新 token 走，改名后不丢进度
                const oldKey = ACTIVE_EP_KEY(project.token), newKey = ACTIVE_EP_KEY(moved.token);
                const v = localStorage.getItem(oldKey);
                if (v != null) { localStorage.setItem(newKey, v); localStorage.removeItem(oldKey); }
              } catch (_) {}
              state.token = moved.token; state.projectName = moved.name;
            }
            await loadProjects();
            toast(`已重命名，磁盘文件夹同步改为「${moved.name}」`);
          } else {
            await FS.renameProject(project.token, name);
            await loadProjects();
            if (state.token === project.token) state.projectName = name;
            toast(`已重命名卡片，仍指向文件夹「${dirName || "未知"}」（旧授权目录卡不改磁盘目录名）`);
          }
          renderDesk();
        } catch (error) {
          toast("重命名失败：" + (error?.message || error), true);
        }
      }));
      card.querySelector(".pc-dup")?.addEventListener("click", stop(async () => {
        try {
          const dup = await FS.duplicateProject(project.token);
          await loadProjects();
          toast(`已复制卡片「${dup.name}」，与「${dirName || "原目录"}」指向同一文件夹（未复制剧情文件）`);
          renderDesk();
        } catch (error) {
          toast("复制失败：" + (error?.message || error), true);
        }
      }));
      card.querySelector(".pc-del").addEventListener("click", stop(async () => {
        await deleteProject(project);
        renderDesk();
      }));
      grid.appendChild(card);
      statJobs.push([project, card]);
    });
    intro.appendChild(grid);
    body.appendChild(intro);
    // 必须等网格接入 DOM 再回填：缓存命中时 fillProjectStats 全程无 await，
    // 若在建卡循环里调用，card.isConnected 还是 false，直接 return → 永远「统计中…」。
    statJobs.forEach(([project, card]) => fillProjectStats(project, card));
  }

  /* ---- 项目卡统计：扫 剧集/EPxxx 产出文件，会话缓存，loadProjects 时失效 ---- */
  const projectStats = new Map(); // token -> stats

  function fmtStamp(ms) {
    if (!ms) return "—";
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  async function scanProjectStats(token) {
    const stats = { epCount: 0, scriptDone: 0, boardDone: 0, lastModified: 0, error: "", noAuth: false };
    if (!(await FS.hasPermission(token))) {
      stats.noAuth = true;
      return stats;
    }
    try {
      const root = await FS.listDir(token, "剧集");
      const eps = root.dirs.filter((d) => /^EP\d+/i.test(d.name));
      stats.epCount = eps.length;
      // 各集并行扫；每集只对已知产出文件取时间戳，不对整目录逐文件 getFile。
      await Promise.all(eps.map(async (ep) => {
        try {
          const listed = await FS.listDirDetail(token, "剧集/" + ep.name, EP_FILE_NAMES);
          const names = new Set(listed.files.map((f) => f.name));
          if (names.has("剧本.md")) stats.scriptDone += 1;
          if (names.has("H3分镜.md")) stats.boardDone += 1;
          listed.files.forEach((f) => { if (f.lastModified > stats.lastModified) stats.lastModified = f.lastModified; });
        } catch (_) { /* 单集读失败只少计一集，不废整卡统计 */ }
      }));
    } catch (error) {
      // 新授权的空目录还没有 剧集/：视为 0 集（导入小说会自动建），不算失败。
      if (error?.name === "NotFoundError") return stats;
      stats.error = error?.message || String(error);
    }
    return stats;
  }

  // 扫描整体超时兜底：IndexedDB 偶发被其他 frame 占锁时 open 不回调，
  // 光靠 try/catch 拦不住挂起的 Promise，卡片会永远停在「统计中…」。
  function withTimeout(promise, ms) {
    return Promise.race([
      promise,
      new Promise((_, reject) => {
        window.setTimeout(() => reject(new Error("统计超时，点「刷新」重试")), ms);
      }),
    ]);
  }

  async function fillProjectStats(project, card) {
    const statsHost = card.querySelector(".pc-stats");
    try {
      let stats = projectStats.get(project.token);
      if (!stats) {
        stats = await withTimeout(scanProjectStats(project.token), 8000);
        projectStats.set(project.token, stats);
      }
      // 卡片可能已被新一轮 renderDesk 替换，别往旧节点上写。
      if (!card.isConnected || !statsHost.isConnected) return;
      const n = stats.epCount;
      const pct = n ? Math.round((stats.scriptDone / n) * 100) : 0;
      const badges = stats.noAuth
        ? '<span class="pc-badge is-warn">授权待确认</span>'
        : stats.error
          ? `<span class="pc-badge is-warn" title="${escapeHtml(stats.error)}">读取失败</span>`
          : !n
            ? '<span class="pc-badge">暂无剧集</span>'
            : `<span class="pc-badge">EP ${n}</span><span class="pc-badge">剧本 ${stats.scriptDone}/${n}</span><span class="pc-badge">分镜 ${stats.boardDone}/${n}</span>`;
      const bar = n && !stats.noAuth && !stats.error
        ? `<div class="pc-bar" title="剧本完成度 ${pct}%"><i style="width:${pct}%"></i></div>`
        : "";
      const meta =
        `<div class="pc-meta"><span>打开 ${fmtStamp(project.lastOpened)}</span>` +
        `<span>修改 ${fmtStamp(stats.lastModified)}</span></div>`;
      statsHost.outerHTML = `<div class="pc-stats">${badges}</div>` + bar + meta;
      card.title = `创建 ${fmtStamp(project.createdAt)} · 点按打开`;
    } catch (error) {
      // 统计层任何意外都不能让卡片永远停在「统计中…」。
      if (card.isConnected && statsHost.isConnected) {
        statsHost.innerHTML = `<span class="pc-badge is-warn" title="${escapeHtml(error?.message || error)}">统计失败</span>`;
      }
    }
  }

  // 非法文件夹名字符（Windows）＋路径分隔，挡在入口免得建目录时才报错。
  function safeProjectName(raw) {
    const name = String(raw || "").trim().replace(/[\\/:*?"<>|]/g, "").replace(/^\.+/, "");
    return name.slice(0, 60);
  }

  /* ---- 项目模式弹框：新建（名称+二选一）与切换（只二选一）共用。
     resolve({name?, mode})；取消/遮罩/Esc → null。遮罩模式仿 openManuDialog。 ---- */
  function openProjectModeModal(opts) {
    return new Promise((resolve) => {
      document.querySelectorAll(".confirm-manu-modal").forEach((m) => m.remove());
      let settled = false;
      const finish = (val) => { if (!settled) { settled = true; resolve(val); } };
      const overlay = el("div", "confirm-manu-modal");
      const box = el("div", "confirm-manu-box np-modal");
      box.innerHTML = `<strong style="display:block;margin:0 0 4px;font-size:15px;">${escapeHtml(opts.title)}</strong>`
        + (opts.subtitle ? `<p class="np-sub">${escapeHtml(opts.subtitle)}</p>` : "");
      let nameInp = null;
      if (opts.withName) {
        const row = el("div", "confirm-manu-row");
        row.appendChild(el("label", "confirm-manu-label", "项目名（＝根目录下的文件夹名）"));
        nameInp = el("input", "confirm-manu-input np-name");
        nameInp.type = "text"; nameInp.autocomplete = "off"; nameInp.placeholder = "例：长夜将明";
        row.appendChild(nameInp);
        box.appendChild(row);
      }
      const cards = el("div", "np-cards");
      let picked = opts.mode || "flow";
      const chips = [];
      PROJECT_MODES.forEach((m) => {
        const chip = el("button", "np-card" + (m.id === picked ? " is-active" : ""));
        chip.type = "button";
        chip.innerHTML = `<span class="np-card-head"><b>${escapeHtml(m.title)}</b><span class="np-card-badge">${escapeHtml(m.badge)}</span></span><small>${escapeHtml(m.desc)}</small>`;
        chip.addEventListener("click", () => {
          picked = m.id;
          chips.forEach((c) => c.classList.toggle("is-active", c === chip));
        });
        chips.push(chip);
        cards.appendChild(chip);
      });
      box.appendChild(cards);
      const actionsRow = el("div", "confirm-manu-actions");
      const okBtn = el("button", "btn-primary np-ok", opts.withName ? "创建项目" : "保存");
      okBtn.type = "button";
      const cancelBtn = el("button", "btn-ghost confirm-manu-cancel", "取消");
      cancelBtn.type = "button";
      actionsRow.append(okBtn, cancelBtn);
      box.append(actionsRow);
      overlay.appendChild(box);
      document.body.appendChild(overlay);
      (nameInp || chips[0]).focus();
      const close = () => {
        overlay.remove();
        document.removeEventListener("keydown", onKey);
        finish(null);
      };
      const onKey = (e) => {
        if (e.key === "Escape" && !openCombo) close();
        else if (e.key === "Enter" && (!nameInp || e.target === nameInp)) okBtn.click();
      };
      overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
      document.addEventListener("keydown", onKey);
      cancelBtn.addEventListener("click", close);
      okBtn.addEventListener("click", () => {
        if (nameInp) {
          const name = safeProjectName(nameInp.value);
          if (!name) { toast("项目名不能为空或只含非法字符", true); nameInp.focus(); return; }
          finish({ name, mode: picked });
        } else finish({ mode: picked });
        overlay.remove();
        document.removeEventListener("keydown", onKey);
      });
    });
  }

  async function addProject() {
    // 未授权根：本次点击直接引导授权（picker 必须是 handler 里首个 await——
    // 前置 confirm/prompt 会消耗用户手势激活，之后弹框会被浏览器拒绝）。
    if (!state.hasRoot) {
      try {
        const rec = await FS.pickRootDirectory();
        state.hasRoot = true;
        state.sub = await FS.effectiveSubdir("story"); // 新根的塌陷决策立刻生效
        toast("已授权根目录「" + (rec?.name || "") + "」，再点一次「添加项目」即可免弹框新建");
      } catch (error) {
        const cancelled = error && (error.name === "AbortError" || error.name === "NotAllowedError");
        if (!cancelled) toast("授权根目录失败：" + (error?.message || error), true);
      }
      return null;
    }
    // 本分支无系统弹框（授权走上分支），自制 modal 不消耗手势激活
    const sub = await FS.effectiveSubdir("story");
    const picked = await openProjectModeModal({
      withName: true,
      title: "新建项目",
      subtitle: sub ? `将在根目录「${sub}」下建同名文件夹` : "将在根目录下建同名文件夹",
      mode: "flow",
    });
    if (!picked) return null;
    const name = picked.name;
    const mode = picked.mode;
    const rel = sub ? `${sub}/${name}` : name;
    try {
      // 已有同名卡 → 复用（对齐旧「重复添加同一目录不产生第二张卡」）；不改它已有的模式。
      const existing = (await FS.listProjects()).find((p) => p.token === FS.rootRelToken(rel));
      if (existing) {
        await FS.touchProject(existing.token);
        await loadProjects();
        toast("项目「" + name + "」已存在，已定位（模式不变）");
        return existing;
      }
      const token = await FS.ensureRootSubdir(rel); // 根下建文件夹，不弹系统框
      await FS.addProject({ token, name, createdAt: Date.now(), lastOpened: Date.now(), mode });
      await loadProjects();
      toast("已添加项目「" + name + "」（" + (PROJECT_MODES.find((m) => m.id === mode)?.title || mode) + "）");
      return { token, name };
    } catch (error) {
      // 缓存假阳性（根句柄在别处失效）：清缓存，引导下次点击走授权
      if (/尚未授权.*根目录|根目录授权已失效/.test(error?.message || "")) {
        state.hasRoot = false;
        toast("根目录授权已失效，请再点一次「添加项目」重新授权", true);
      } else {
        toast("新建项目失败：" + (error?.message || error), true);
      }
      return null;
    }
  }

  /* ===== 项目载入与扫描 ===== */
  async function loadProject(token, name, quiet = false) {
    state.token = token;
    state.projectName = name;
    state.episodes = [];
    state.activeEp = "";
    try {
      await FS.touchProject(token);
    } catch (_) { /* 最近打开更新失败不阻断 */ }
    await scanEpisodes();
    if (!quiet && state.scanError) toast(state.scanError.message || String(state.scanError), true);
    renderDesk();
  }

  async function scanEpisodes() {
    state.episodes = [];
    state.scanError = null;
    let dirs;
    try {
      dirs = await FS.listDir(state.token, "剧集");
    } catch (error) {
      state.scanError = error;
      return;
    }
    const eps = dirs.dirs.filter((d) => /^EP\d+/i.test(d.name));
    for (const ep of eps) {
      const entry = { name: ep.name, files: new Set() };
      try {
        const listed = await FS.listDir(state.token, "剧集/" + ep.name);
        listed.files.forEach((f) => entry.files.add(f.name));
      } catch (_) { /* 单集读失败按空处理 */ }
      state.episodes.push(entry);
    }
    state.episodes.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    if (state.episodes.length) {
      // 恢复该项目上次停留的集；该集已不存在（如被删）才回落最新集。
      const remembered = readRememberedEp();
      state.activeEp = state.episodes.some((x) => x.name === remembered) ? remembered : state.episodes[state.episodes.length - 1].name;
    }
  }

  async function rescanEpisodeFiles(epName) {
    const entry = state.episodes.find((ep) => ep.name === epName);
    if (!entry) return;
    try {
      const listed = await FS.listDir(state.token, "剧集/" + epName);
      entry.files = new Set(listed.files.map((f) => f.name));
    } catch (_) { /* 保持旧状态 */ }
  }

  async function ensureEpisode(epName) {
    if (!state.episodes.some((ep) => ep.name === epName)) {
      state.episodes.push({ name: epName, files: new Set() });
      state.episodes.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    }
    state.activeEp = epName;
    rememberActiveEp(epName);
  }

  /* ===== 阶段 tab（大卡） ===== */
  // 手动模式各阶段的「就绪」判据：视图 tab 是数据源的（确认台/手动出片非文件），改看底层文件。
  const MANUAL_READY_FILES = { assets: ["资产生图提示词.md", "手动资产.md"], board: ["手动分镜.md"] };
  function phaseReady(phaseId) {
    const ep = currentEpisode();
    if (!ep) return false;
    if (activeViews(phaseId).some((v) => ep.files.has(v.name))) return true;
    return isManualMode() && (MANUAL_READY_FILES[phaseId] || []).some((f) => ep.files.has(f));
  }

  function renderPhaseCards() {
    const phases = activePhases();
    // 切项目/切模式后当前阶段可能不在列表里（如手动模式没有 01）：回落到第一项。
    if (!phases.some((p) => p.id === state.phase)) { state.phase = phases[0].id; state.activeView = ""; }
    const row = el("div", "phase-cards" + (isManualMode() ? " is-manual" : ""));
    phases.forEach((phase) => {
      const card = el("button", "phase-card" + (phase.id === state.phase ? " is-active" : ""));
      card.type = "button";
      const ready = phaseReady(phase.id);
      card.innerHTML =
        `<span class="ph-num">${phase.num}</span>` +
        `<span class="ph-main"><strong>${escapeHtml(phase.label)}</strong><small>${escapeHtml(phase.desc)}</small></span>` +
        `<span class="ph-state${ready ? " is-on" : ""}">${ready ? "本集已就绪" : "等待产出"}</span>`;
      card.addEventListener("click", () => {
        state.phase = phase.id;
        state.activeView = "";
        renderDesk();
      });
      row.appendChild(card);
    });
    body.appendChild(row);
  }

  // 手动模式建集唯一入口（一站式走 01 导入卡建集）：写 手动分镜.md 占位头建夹
  // （FS.writeText 自动逐级建目录），扫描后即出现在下拉并切为该集。
  function newEpBtn() {
    const btn = el("button", "btn-ghost db-btn db-add-ep", '<svg class="icon" aria-hidden="true"><use href="#s-icon-plus"></use></svg>新建一集');
    btn.type = "button";
    btn.title = "在 剧集/ 下新建 EPxxx 文件夹（放一个 手动分镜.md 占位），建好自动切到该集";
    btn.addEventListener("click", async () => {
      const name = nextEpName();
      btn.disabled = true;
      try {
        await FS.writeText(state.token, `剧集/${name}/${MANUAL_BOARD_FILE}`,
          `# 手动分镜 · ${name}\n\n> 本文件由「03 手动出片」的单元卡维护：每张「＋ 新增单元」在此追加一个 H3-UNIT-M 块。\n> 手改本文件刷新即生效（格式同 H3 分镜：## 单元ID · 标题 ＋ - 模式：/- 时长： ＋ ### H3 提示词 代码块）。\n`);
        await scanEpisodes();
        state.activeEp = name;
        rememberActiveEp(name);
        state.activeView = "";
        toast(`已新建 ${name}`);
        renderDesk();
      } catch (error) {
        toast("新建失败：" + (error?.message || error), true);
        btn.disabled = false;
      }
    });
    return btn;
  }

  function renderEpRow() {
    const row = el("div", "ep-row");
    row.appendChild(el("span", "db-label", "本集"));
    // 手动模式：01 导入卡（唯一建集入口）不存在，本行补「＋ 新建一集」。
    if (isManualMode()) row.appendChild(newEpBtn());
    const items = state.episodes.length
      ? state.episodes.map((ep) => ({ value: ep.name, label: ep.name }))
      : [{ value: "", label: isManualMode() ? "（还没有剧集，点右侧「＋ 新建一集」）" : "（还没有剧集，去 01 导入小说）" }];
    const combo = comboSelect(items);
    combo.value = state.episodes.length ? state.activeEp : "";
    combo.onChange(() => {
      state.activeEp = combo.value;
      rememberActiveEp(combo.value); // 记住本项目的集，重进不打回最新
      state.activeView = "";
      renderDesk();
    });
    row.appendChild(combo.el);
    const ep = currentEpisode();
    const counts = EP_FILE_NAMES.filter((name) => ep?.files.has(name)).length;
    row.appendChild(el("span", "ep-count", ep ? `${counts}/${EP_FILE_NAMES.length} 个文件` : ""));

    // 删除本集：真删磁盘目录（剧集/EPxxx），不可恢复，故二次确认并写清后果。
    const delEp = el("button", "btn-ghost db-btn db-del-ep", '<svg class="icon" aria-hidden="true"><use href="#s-icon-trash"></use></svg>删除本集');
    delEp.type = "button";
    delEp.hidden = !ep;
    delEp.addEventListener("click", async () => {
      const target = currentEpisode();
      if (!target) return;
      const ok = window.confirm(
        `删除 ${target.name}？\n\n这会永久删除磁盘上「剧集/${target.name}/」整个文件夹` +
        `（${counts} 个文件：原文/剧本/视觉设定/提示词/分镜），无法恢复。\n\n` +
        "只想留别的集就直接删这一个；删完 EP 号会空出来，下次导入仍从最大号往后排。",
      );
      if (!ok) return;
      delEp.disabled = true;
      try {
        await FS.removeTree(state.token, `剧集/${target.name}`);
        await scanEpisodes();
        if (!state.episodes.length) state.activeEp = "";
        else if (!state.episodes.some((x) => x.name === state.activeEp)) {
          state.activeEp = state.episodes[state.episodes.length - 1].name;
        }
        rememberActiveEp(state.activeEp);
        toast(`已删除 ${target.name}（本地文件夹一并删除）`);
        renderDesk();
      } catch (error) {
        toast("删除失败：" + (error?.message || error), true);
        delEp.disabled = false;
      }
    });
    row.appendChild(delEp);
    body.appendChild(row);
  }

  /* ===== 阶段面板 ===== */
  function renderPhasePanel(panel) {
    panel.replaceChildren();
    if (isManualMode()) panel.appendChild(manualHintCard(state.phase));
    else {
      if (state.phase === "script") panel.appendChild(importCard());
      if (state.phase === "assets") panel.appendChild(assetsMergedCard());
      else GEN_TASKS[state.phase].forEach((task) => panel.appendChild(genCard(task)));
    }
    panel.appendChild(viewSection());
  }

  // 手动模式替代 AI 动作卡的说明卡：讲清这一页怎么手动喂料。
  function manualHintCard(phaseId) {
    const card = el("div", "task-card manual-hint-card");
    const txt = phaseId === "assets"
      ? '<strong>手动模式 · 资产</strong>不跑 AI 生成：在下方「生图提示词」点「＋ 新增条目」粘贴你在第三方工具得到的提示词；「资产确认台」用「＋ 新增卡片 / 上传并采用」把自己的图挂到资产上。出片时 03 按 ID 自动匹配这些图。'
      : '<strong>手动模式 · 出片</strong>不跑「剧本转分镜」：下方「手动出片」用「＋ 新增单元」逐幕自建 H3 提示词，参考图从 02 已采用资产挑或传本地图，再逐单元出片。';
    card.appendChild(el("div", "task-row manual-hint", txt));
    return card;
  }

  /* ---- 导入小说（选择文件 / 粘贴文本，可勾选按章拆分多集） ---- */
  // 章节标题识别：第X章/回（中文数字或阿拉伯数字，可带 #前缀），或英文 Chapter N。
  // 「第X章/回」或「Chapter N」独占一行才算标题：章/回 后必须紧跟空白或标点，
  // 「第一章的回忆」这类正文句子不会误判（章 后直接跟汉字）。
  const CHAPTER_RE =
    /^\s*(?:#{1,6}\s*)?(?:第\s*[0-9０-９零〇一二三四五六七八九十百千两]+|[0-9０-９]+\s*[.)、])\s*[章回](?:\s+[^\n]*|[·、．，：:—–\-~～「【（(][^\n]*)?$|^\s*(?:#{1,6}\s*)?Chapter\s+[0-9IVXLCDM]+(?:[.:：\-—–\s][^\n]*)?$/i;

  function splitChapters(text) {
    const lines = String(text || "").split(/\r?\n/);
    const segs = [];
    let pre = [];
    let cur = null;
    lines.forEach((line) => {
      if (CHAPTER_RE.test(line)) {
        if (cur) segs.push(cur);
        cur = { title: line.trim().replace(/^#+\s*/, ""), lines: [line] };
      } else if (cur) {
        cur.lines.push(line);
      } else {
        pre.push(line);
      }
    });
    if (cur) segs.push(cur);
    const preText = pre.join("\n").trim();
    if (preText.length >= 50) segs.unshift({ title: "（开头无章节标题部分）", lines: [preText] });
    return segs.map((seg) => ({ title: seg.title, text: seg.lines.join("\n").trim() }));
  }

  function importCard() {
    const card = el("div", "task-card");
    card.appendChild(el("div", "task-head", '<svg class="icon"><use href="#s-icon-folder"></use></svg><strong>导入小说</strong>'));

    const row = el("div", "task-row");
    row.appendChild(el("label", "task-label", "目标集"));
    const ep = epSelectWithNew();
    row.appendChild(ep.el);
    const tabs = el("div", "import-tabs");
    const tabFile = el("button", "import-tab", "选择文件");
    const tabPaste = el("button", "import-tab", "粘贴文本");
    [tabFile, tabPaste].forEach((b) => { b.type = "button"; tabs.appendChild(b); });
    row.appendChild(tabs);
    const splitToggle = el("button", "import-split-toggle is-active", "按章拆分多集");
    splitToggle.type = "button";
    splitToggle.title = "默认开启：识别「第X章/Chapter N」标题自动拆成多集（一章一集）；关掉才手动指定目标集";
    ep.disabled = true;
    ep.title = "拆分模式自动新建集，目标集下拉暂不生效";
    row.appendChild(splitToggle);
    card.appendChild(row);

    const sourceHost = el("div", "import-source");
    card.appendChild(sourceHost);
    const info = el("p", "task-info", "未选择文件");
    card.appendChild(info);
    // splitHost 延后到主按钮之后再挂：拆分预览展示在「按章拆分预览」按钮下方。
    const splitHost = el("div", "split-preview");

    let mode = "file";
    let splitOn = true;
    let picked = null;
    let pasteText = "";

    const pasteInfo = () =>
      pasteText.trim() ? `已粘贴 ${pasteText.length.toLocaleString()} 字` : "在下方框里直接粘贴小说正文";

    const currentText = () => (mode === "file" ? picked?.text : pasteText) || "";

    function renderSource() {
      sourceHost.replaceChildren();
      tabFile.classList.toggle("is-active", mode === "file");
      tabPaste.classList.toggle("is-active", mode === "paste");
      if (mode === "file") {
        const fileBtn = el("label", "btn-ghost task-file-btn", picked ? `已选 ${picked.name}，重新选择` : "选择小说文件（.txt / .md）");
        fileBtn.style.cursor = "pointer";
        const fileInput = el("input");
        fileInput.type = "file";
        fileInput.accept = ".txt,.md";
        fileInput.hidden = true;
        fileBtn.appendChild(fileInput);
        sourceHost.appendChild(fileBtn);
        info.textContent = picked ? `已读取 ${picked.name} · ${picked.text.length.toLocaleString()} 字` : "未选择文件";
        fileInput.addEventListener("change", () => {
          const file = fileInput.files && fileInput.files[0];
          if (!file) { picked = null; info.textContent = "未选择文件"; renderSource(); refreshPreview(); return; }
          const reader = new FileReader();
          reader.onload = () => {
            picked = { name: file.name, text: String(reader.result || "") };
            renderSource();
            refreshPreview();
          };
          reader.onerror = () => toast("读取文件失败：" + file.name, true);
          reader.readAsText(file, "utf-8");
        });
      } else {
        const box = el("textarea", "task-extra");
        box.rows = 8;
        box.placeholder = splitOn
          ? "粘贴正文（一章就写一集，多章自动拆成多集；标题支持「第X章/第X回/Chapter N」）"
          : "直接粘贴小说正文（纯文本，上限 6 万字；换行与空行会原样写入 原文.md）";
        box.value = pasteText;
        box.addEventListener("input", () => {
          pasteText = box.value;
          info.textContent = pasteInfo();
          refreshPreviewSoon();
        });
        sourceHost.appendChild(box);
        info.textContent = pasteInfo();
      }
    }
    tabFile.addEventListener("click", () => { mode = "file"; clearPreview(); renderSource(); refreshPreview(); });
    tabPaste.addEventListener("click", () => { mode = "paste"; clearPreview(); renderSource(); refreshPreview(); });

    splitToggle.addEventListener("click", () => {
      splitOn = !splitOn;
      splitToggle.classList.toggle("is-active", splitOn);
      ep.disabled = splitOn;
      ep.title = splitOn ? "拆分模式自动新建集，目标集下拉暂不生效" : "";
      renderSource();
      refreshPreview();
    });

    function clearPreview() { splitHost.replaceChildren(); }

    // 拆分预览不再自动出现：改由「按章拆分预览」按钮点开。
    // 选完文件/粘贴/切 tab 只收起旧预览（避免内容变了还挂着过期行）。
    function refreshPreview() { clearPreview(); }
    let previewTimer = 0;
    const refreshPreviewSoon = () => {
      window.clearTimeout(previewTimer);
      previewTimer = window.setTimeout(refreshPreview, 250);
    };
    const syncSaveLabel = () => { save.textContent = splitOn ? "按章拆分预览" : "写入 原文.md"; };

    // 拆分预览：每章一行（目标集/标题/字数），过长章标红；确认后逐集写入。
    // 单章/无标题不再拦截：整篇按 1 集写入（无标题时提示可关掉开关手动选目标集）。
    function renderPreview() {
      const text = currentText();
      if (!text.trim()) { toast(mode === "file" ? "先选择并读取一个小说文件" : "先粘贴小说正文", true); return; }
      let segs = splitChapters(text);
      if (!segs.length) segs = [{ title: "全文（未识别到章节标题）", text }];
      const start = parseInt(nextEpName().slice(2), 10);
      const rows = segs.map((seg, i) => {
        const name = "EP" + String(start + i).padStart(3, "0");
        const over = seg.text.length > 60000;
        return `<div class="split-row${over ? " is-warn" : ""}"><span class="sr-ep">${name}</span><span class="sr-title">${escapeHtml(seg.title)}</span><span class="sr-count">${seg.text.length.toLocaleString()} 字${over ? " · 超 6 万字 ⚠" : ""}</span></div>`;
      }).join("");
      const note = segs.length === 1 && !CHAPTER_RE.test(segs[0].title)
        ? '<div class="split-note">没识别到「第X章/Chapter N」标题，整篇将写入 1 集；要手动选目标集请关掉「按章拆分多集」。</div>'
        : "";
      splitHost.innerHTML =
        `<div class="split-head">识别出 <b>${segs.length}</b> 章，将从 ${"EP" + String(start).padStart(3, "0")} 起新建 ${segs.length} 集（已有集不受影响）</div>` +
        note + rows;
      const actions = el("div", "task-actions");
      const confirmBtn = el("button", "btn-primary", `确认写入 ${segs.length} 集`);
      confirmBtn.type = "button";
      confirmBtn.addEventListener("click", () => writeSegments(segs, start, confirmBtn));
      const cancel = el("button", "btn-ghost", "取消");
      cancel.type = "button";
      cancel.addEventListener("click", clearPreview);
      actions.append(confirmBtn, cancel);
      splitHost.appendChild(actions);
    }

    async function writeSegments(segs, start, confirmBtn) {
      const over = segs.find((s) => s.text.length > 60000);
      if (over) { toast(`「${over.title}」超过 6 万字，单次生成放不下，请先拆分该章。`, true); return; }
      confirmBtn.disabled = true;
      try {
        for (let i = 0; i < segs.length; i++) {
          const name = "EP" + String(start + i).padStart(3, "0");
          await FS.writeText(state.token, `剧集/${name}/原文.md`, segs[i].text);
          await ensureEpisode(name);
          await rescanEpisodeFiles(name);
        }
        toast(`已按章写入 ${segs.length} 集 原文.md`);
        renderDesk();
      } catch (error) {
        toast("写入失败：" + (error?.message || error), true);
        confirmBtn.disabled = false;
      }
    }

    const save = el("button", "btn-primary", "按章拆分预览");
    save.type = "button";
    save.addEventListener("click", async () => {
      if (splitOn) { renderPreview(); return; }
      const text = currentText();
      if (!text.trim()) { toast(mode === "file" ? "先选择并读取一个小说文件" : "先粘贴小说正文", true); return; }
      const target = ep.value;
      if (text.length > 60000) {
        toast("原文超过 6 万字：打开「按章拆分多集」自动分集，或手动拆段逐集导入。", true);
        return;
      }
      const exists = state.episodes.some((x) => x.name === target && x.files.has("原文.md"));
      if (exists && !window.confirm(`${target}/原文.md 已存在，覆盖？`)) return;
      try {
        await FS.writeText(state.token, `剧集/${target}/原文.md`, text);
        await ensureEpisode(target);
        await rescanEpisodeFiles(target);
        toast(`已写入 剧集/${target}/原文.md`);
        renderDesk();
      } catch (error) {
        toast("写入失败：" + (error?.message || error), true);
      }
    });
    card.appendChild(save);
    card.appendChild(splitHost);
    syncSaveLabel();
    renderSource();
    return card;
  }

  function epSelectWithNew() {
    const next = nextEpName();
    const items = state.episodes.map((ep) => ({ value: ep.name, label: ep.name }));
    items.push({ value: next, label: next + "（新建）" });
    const combo = comboSelect(items);
    combo.value = state.episodes.length ? state.activeEp : next;
    return combo;
  }

  /* ---- 出图规格选择器（对应 skill 的《资产生图参数确认卡》） ----
     下拉组渲染成可换行的行；值存 localStorage（一次项目确认一次，后续沿用），
     选定即当「已确认」，不再让单次 API 调用自己弹卡。api.read(groups) 返回要拼进请求的规格行。 */
  function buildSpecPicker(specKey, groups, extraNote) {
    groups = groups || SPEC_GROUPS[specKey] || [];
    const picks = {};
    const host = el("div", "task-spec");
    host.appendChild(el("span", "task-label task-spec-title", "出图规格"));
    const hint = el("p", "task-hint task-spec-hint", "按 skill 的确认卡提前定完规格——生成结果不再输出确认卡，直接出成稿；选档会被记住，下次打开沿用。");
    groups.forEach((group) => {
      const wrap = el("div", "task-spec-field");
      wrap.appendChild(el("label", "task-label", group.label));
      const saved = specSaved?.[specKey]?.[group.key];
      const value = group.options.some((o) => o.value === saved) ? saved : group.def;
      picks[group.key] = value;
      const combo = comboSelect(group.options.map((o) => ({ value: o.value, label: o.label })));
      combo.value = value;
      combo.el.classList.add("task-spec-combo");
      combo.onChange((next) => {
        picks[group.key] = next;
        persist();
      });
      wrap.appendChild(combo.el);
      host.appendChild(wrap);
    });
    if (extraNote) hint.innerHTML += "<br>" + escapeHtml(extraNote);
    host.appendChild(hint);

    function persist() {
      try {
        specSaved = specSaved || {};
        specSaved[specKey] = { ...picks };
        localStorage.setItem(SPEC_KEY, JSON.stringify(specSaved));
      } catch (_) { /* 隐私模式写不进就只留本次会话 */ }
    }

    return {
      el: host,
      // 返回 [{ label, brief }]：brief 拼进请求，label 给界面/注释。
      read() {
        return groups.map((group) => {
          const option = group.options.find((o) => o.value === picks[group.key]) || group.options[0];
          return { label: group.label, brief: option.brief || option.label, value: option.value, key: group.key };
        });
      },
      picks,
    };
  }

  /* ---- 生成卡（预览→保存门禁）。带 task.types 的卡（生图提示词）拆成四个类型页签：
     输入/骨架共享在上（genCard），每页签一套 规格/上限/预览/动作（buildGenPane），
     保存只合并自己那一类段落。其余卡 types 缺失 → 单页签，DOM 与旧版一致。 ---- */
  function genCard(task, opts = {}) {
    // embedded：02 合并卡内的卡体——无卡头、根节点 .task-card-body，由合并卡控制显隐。
    const card = el("div", opts.embedded ? "task-card-body" : "task-card");
    if (!opts.embedded) card.appendChild(el("div", "task-head", '<svg class="icon"><use href="#s-icon-script"></use></svg><strong>' + escapeHtml(task.label) + "</strong>"));

    const row = el("div", "task-row");
    row.appendChild(el("label", "task-label", "输入"));
    const inputSel = comboSelect([]);
    row.appendChild(inputSel.el);
    let refSel = null;
    if (task.reference) {
      row.appendChild(el("label", "task-label", "参考（可选）"));
      refSel = comboSelect([]);
      row.appendChild(refSel.el);
    }
    row.appendChild(el("label", "task-label", "输出"));
    const outFixed = el("span", "task-out-fixed", task.output);
    outFixed.title = "本卡输出固定写入该文件（查看区与下游卡都按此文件名读取）";
    row.appendChild(outFixed);
    card.appendChild(row);

    // 骨架选择器移进各页签（buildGenPane 内建）：类型页签默认用本类专用模板。
    const shared = { inputSel, refSel };
    const panes = task.types
      ? task.types.map((type) => buildGenPane(task, type, shared))
      : [buildGenPane(task, null, shared)];

    if (task.types) {
      const tabs = el("div", "task-type-tabs");
      panes.forEach((pane, idx) => {
        const chip = el("button", "task-type-chip" + (idx === 0 ? " is-active" : ""), escapeHtml(pane.type.label));
        chip.type = "button";
        chip.addEventListener("click", () => {
          tabs.querySelectorAll(".task-type-chip").forEach((c) => c.classList.toggle("is-active", c === chip));
          panes.forEach((p) => { p.el.hidden = p !== pane; });
        });
        tabs.appendChild(chip);
      });
      card.appendChild(tabs);
      panes.forEach((p, idx) => { p.el.hidden = idx !== 0; card.appendChild(p.el); });
    } else {
      card.appendChild(panes[0].el);
    }

    // 输入就绪提示（建卡时一次；保存走局部刷新，输入文件集合变化会重建卡）。
    const entry = currentEpisode();
    const choices = EP_FILE_NAMES.filter((name) => entry?.files.has(name));
    // 输入下拉：只列本卡白名单 task.inputs（缺省＝全部 EP 文件）里、本集存在的文件；
    // 首选 task.input，缺则退 inputFallback；都不在就放一个「（缺 X）」空占位并选中，
    // 绝不退回抓列表第一项（否则 03 卡会在没有 剧本.md 时偷用 原文.md 当输入）。
    const allowed = task.inputs || EP_FILE_NAMES;
    const inChoices = choices.filter((name) => allowed.includes(name));
    const fb = task.inputFallback && inChoices.includes(task.inputFallback) ? task.inputFallback : "";
    const wantInput = task.input && !inChoices.includes(task.input) && !fb ? task.input : "";
    const inItems = inChoices.length
      ? inChoices.map((name) => ({ value: name, label: name }))
      : wantInput
        ? [{ value: "", label: `（缺 ${wantInput}）` }]
        : [{ value: "", label: "（本集还没有可用输入）" }];
    const inputItems = wantInput && inChoices.length
      ? [{ value: "", label: `（缺 ${wantInput}）` }, ...inItems]
      : inItems;
    inputSel.setOptions(inputItems);
    if (task.input && inputSel.hasOption(task.input)) inputSel.value = task.input;
    else if (fb) inputSel.value = task.inputFallback;
    else if (task.input) inputSel.value = "";
    // 参考下拉：单列自己的白名单 task.refInputs（缺省＝全部 EP 文件），带「（不参考）」空项。
    // 默认恒为「（不参考）」（用户口径：不自动带参考，要参考自己选）；task.reference 只用来决定要不要建这个下拉，不再当默认选中项。
    if (refSel) {
      const refAllowed = task.refInputs || EP_FILE_NAMES;
      const refChoices = choices.filter((name) => refAllowed.includes(name));
      const refItems = refChoices.map((name) => ({ value: name, label: name }));
      refSel.setOptions([{ value: "", label: "（不参考）" }, ...refItems]);
      refSel.value = "";
    }
    // continueMode 卡的提示随模式变，交给 pane 自己写；其余卡在此定一次。
    if (!task.continueMode) {
      const usedFallback = task.inputFallback && !entry?.files.has(task.input) && entry?.files.has(task.inputFallback);
      const noteText = entry && entry.files.has(inputSel.value)
        ? (usedFallback
          ? `缺 ${task.input}，按 ${task.inputFallback} 生成（先切「视觉设定」模式跑一次再生成能锁定身份锚点）`
          : `输入 ${inputSel.value} 就绪`)
        : `缺 ${task.input}——先完成上游环节（导入/转剧本/资产提取）。`;
      panes.forEach((p) => p.setNote(noteText));
    }

    return card;
  }

  // 02 合并卡：一张「资产生成」卡，模式胶囊切「视觉设定 / 生图提示词」两档，
  // 档内各是原 genCard 全套（输入/规格/页签/保存互不干涉），功能与旧两张卡逐字一致。
  function assetsMergedCard() {
    const card = el("div", "task-card");
    card.appendChild(el("div", "task-head", '<svg class="icon"><use href="#s-icon-script"></use></svg><strong>资产生成</strong>'));

    const modeRow = el("div", "task-row task-mode-row");
    modeRow.appendChild(el("span", "task-hint", "模式"));
    const bodies = {};
    const chips = [];
    const applyMode = (mode) => {
      chips.forEach((c) => c.classList.toggle("is-active", c.dataset.value === mode));
      Object.keys(bodies).forEach((k) => { bodies[k].hidden = k !== mode; });
      try { localStorage.setItem(ASSETS_MODE_KEY, mode); } catch (_) { /* 隐私模式等写入失败不影响本次切换 */ }
    };
    const modeChip = (value, label, title) => {
      const chip = el("button", "task-mode-chip", label);
      chip.type = "button";
      chip.dataset.value = value;
      chip.title = title;
      chip.addEventListener("click", () => applyMode(value));
      chips.push(chip);
      modeRow.appendChild(chip);
    };
    modeChip("visual", "视觉设定", "剧本.md → 视觉设定.md：拆人物/生物/地点/道具的设定层，不出图条目。");
    modeChip("prompts", "生图提示词", "视觉设定.md（缺则退剧本.md）→ 资产生图提示词.md：出 IMG 条目与可复制正文，供确认台出图。");
    card.appendChild(modeRow);

    bodies.visual = genCard(GEN_TASKS.assets[0], { embedded: true });
    bodies.prompts = genCard(GEN_TASKS.assets[1], { embedded: true });
    card.appendChild(bodies.visual);
    card.appendChild(bodies.prompts);

    let saved = "prompts";
    try { saved = localStorage.getItem(ASSETS_MODE_KEY) || "prompts"; } catch (_) { /* 读不到用默认 */ }
    applyMode(bodies[saved] ? saved : "prompts");
    return card;
  }

  // 一个生成页签：type=null 为传统单页签（保存=整篇覆盖+renderDesk）；
  // type 非空为类型页签（规格按类型组装、保存=分段合并、局部刷新）。
  function buildGenPane(task, type, shared) {
    const pane = el("div", "task-pane");
    // 输出名：本卡输出固定 task.output（输出框是只读文本，不再是可改的下拉）。
    const outName = () => task.output;

    // 骨架：每页签各一个选择器，只列本卡/本页签真正相关的内置骨架（自定义模板始终保留）。
    // 类型页签＝本类专用模板；单页签卡＝task.template。不相关的阶段骨架（如 02 里混进 H3 视频、
    // 设定卡）不再出现在下拉里——它们各有自己的卡或只在画布设置页用。
    const tplRow = el("div", "task-row");
    tplRow.appendChild(el("label", "task-label", "骨架"));
    const defTpl = (type && type.template) ? type.template : task.template;
    // continueMode 卡整篇/追加两档各有骨架，都列出来（模式切换时自动选中对应骨架）。
    const builtinOk = new Set([defTpl, task.continueTemplate].filter(Boolean));
    const allTpls = GEN ? GEN.templates() : [];
    const tplOpts = allTpls
      .filter((tpl) => !tpl.builtin || builtinOk.has(tpl.id))
      .map((tpl) => ({ value: tpl.id, label: tpl.name }));
    const tplSel = comboSelect(tplOpts);
    if (tplSel.hasOption(defTpl)) tplSel.value = defTpl;
    tplRow.appendChild(tplSel.el);
    pane.appendChild(tplRow);

    // 出图规格：skill 的《资产生图参数确认卡》改成下拉，选定即视为已确认，随请求带过去。
    // 类型页签按 specKey "image:<类型>" 各自记住一套规格（视图/背景按类型选项集校验）。
    let specPicker = null;
    if (task.spec && type) {
      specPicker = buildSpecPicker("image:" + type.id, typeSpecGroups(type), typeSpecNote(type));
      pane.appendChild(specPicker.el);
    } else if (task.spec) {
      specPicker = buildSpecPicker(task.spec);
      pane.appendChild(specPicker.el);
    }

    // 单一输入框：continueMode 卡随模式换占位（整篇＝补充要求 / 追加＝本段输入），不再两个框。
    const extra = el("textarea", "task-extra");
    const EXTRA_PH = type
      ? `补充要求（可选）：本类的额外要求，如「${type.label}」里必须出哪几个、造型范围…`
      : "补充要求（可选）：目标时长、必须保留的设定、风格…";
    extra.placeholder = EXTRA_PH;
    extra.rows = 2;
    pane.appendChild(extra);

    // continueMode 卡（剧本转分镜）三档：整篇（覆盖）＝读输入文件、覆盖保存；追加·剧本/追加·灵感＝读输出文件尾部当前文、可传图、追加保存。
    let cardMode = "fresh";
    const pickedImages = []; // { name, dataUrl, previewUrl, chip }
    const MAX_IMG = 6;
    const MAX_TOTAL_B64 = 3.5 * 1024 * 1024; // 代理体上限 4MiB 留余量（system+user 文本也占）
    let modeRow = null;
    let imgRow = null;
    let imgHost = null;
    const totalB64 = () => pickedImages.reduce((sum, im) => sum + im.dataUrl.length, 0);
    if (task.continueMode) {
      modeRow = el("div", "task-row task-mode-row");
      const modeHint = el("span", "task-hint", "模式");
      modeRow.appendChild(modeHint);
      const modeChip = (value, label, title) => {
        const chip = el("button", "task-mode-chip", label);
        chip.type = "button";
        chip.dataset.value = value;
        chip.title = title;
        chip.addEventListener("click", () => applyMode(value));
        modeRow.appendChild(chip);
      };
      modeChip("fresh", "整篇（覆盖）", "按「输入」文件从零写整篇分镜，保存覆盖 " + task.output);
      modeChip("append", "追加·剧本", "接着 " + task.output + " 尾部，按「输入」剧本从已分镜场次之后逐场往后推，保存＝追加不覆盖");
      modeChip("free", "追加·灵感", "不读剧本——纯按你写的灵感/图片写一个全新单元接到尾部（临时冒出的点子用这个）");
      pane.appendChild(modeRow);

      imgRow = el("div", "task-row task-imgrow");
      const pickBtn = el("label", "btn-ghost task-img-pick", "选择图片（可多选）");
      pickBtn.style.cursor = "pointer";
      const imgInput = el("input");
      imgInput.type = "file";
      imgInput.accept = "image/*";
      imgInput.multiple = true;
      imgInput.hidden = true;
      pickBtn.appendChild(imgInput);
      imgRow.appendChild(pickBtn);
      imgRow.appendChild(el("span", "task-hint", "传图需所选文本模型支持视觉（gpt-4o / gemini / claude / qwen-vl 等）；不支持时生成会报错。图片自动压到 ≤1024px 再上传。"));
      pane.appendChild(imgRow);

      imgHost = el("div", "task-imgs");
      pane.appendChild(imgHost);

      function removeChip(im) {
        pickedImages.splice(pickedImages.indexOf(im), 1);
        URL.revokeObjectURL(im.previewUrl);
        im.chip.remove();
      }
      async function addFiles(files) {
        for (const file of files) {
          if (!/^image\//i.test(file.type || "")) continue;
          if (pickedImages.length >= MAX_IMG) { toast(`最多 ${MAX_IMG} 张图，多余的已忽略`, true); break; }
          const previewUrl = URL.createObjectURL(file);
          try {
            const dataUrl = await GEN.downscaleToDataUrl(file);
            if (totalB64() + dataUrl.length > MAX_TOTAL_B64) {
              URL.revokeObjectURL(previewUrl);
              toast(`图片总量接近上限（约 3.5MB），「${file.name}」未加入——删几张再传`, true);
              continue;
            }
            const im = { name: file.name, dataUrl, previewUrl, chip: null };
            const chip = el("div", "task-img-chip");
            const thumb = el("img");
            thumb.src = previewUrl;
            thumb.alt = file.name;
            thumb.title = file.name;
            const del = el("button", "task-img-del", "×");
            del.type = "button";
            del.title = "移除这张图";
            del.addEventListener("click", () => removeChip(im));
            chip.append(thumb, del);
            im.chip = chip;
            imgHost.appendChild(chip);
            pickedImages.push(im);
          } catch (error) {
            URL.revokeObjectURL(previewUrl);
            toast("图片处理失败：" + (error?.message || error), true);
          }
        }
      }
      imgInput.addEventListener("change", () => {
        const files = Array.from(imgInput.files || []);
        imgInput.value = "";
        if (files.length) addFiles(files);
      });
    }

    // 「附带已采用图」开关（task.attachAdopted）：把 02 确认台的采用图随请求发给视觉模型，
    // 分镜按真实图写而不是照视觉设定想象。三档都显示；关闭时退回纯文本口径。
    let attachAdopted = true;
    if (task.attachAdopted) {
      const adoptRow = el("div", "task-row task-adopt-row");
      const adoptBox = el("label", "task-adopt");
      const adoptCb = el("input");
      adoptCb.type = "checkbox";
      adoptCb.checked = true;
      adoptBox.append(adoptCb, el("span", "task-adopt-label", "附带已采用图"));
      adoptRow.appendChild(adoptBox);
      adoptRow.appendChild(el("span", "task-hint", "把本集 02 确认台已采用的资产图随请求发给文本模型，分镜按真实图写；模型需支持视觉，图上没有的细节才由视觉设定补。"));
      adoptCb.addEventListener("change", () => { attachAdopted = adoptCb.checked; updateModeNote(); });
      pane.appendChild(adoptRow);
    }

    const row3 = el("div", "task-row");
    row3.appendChild(el("label", "task-label", "输出上限"));
    const maxTok = el("input", "task-maxtok");
    maxTok.type = "number";
    maxTok.min = "1024";
    maxTok.step = "1024";
    maxTok.value = String(task.continueMode ? GEN_MAX_TOKENS_BOARD : GEN_MAX_TOKENS_DEFAULT);
    maxTok.title =
      "max_tokens：模型单次最多输出多少 token（推理模型的思考也算在这里）。" +
      "填得比所选模型的真实 max 输出还大也不会多出，会被静默截到模型上限；太小会把成稿拦腰截断。";
    row3.appendChild(maxTok);
    pane.appendChild(row3);

    const presetRow = el("div", "task-preset");
    presetRow.appendChild(el("span", "task-hint", "预设"));
    const PRESETS = [8192, 16384, 32768, 65536, 131072];
    PRESETS.forEach((value) => {
      const chip = el("button", "task-preset-chip", (value / 1024).toLocaleString() + "K");
      chip.type = "button";
      chip.dataset.value = String(value);
      chip.title = "设为 " + value.toLocaleString() + " token";
      chip.addEventListener("click", () => {
        maxTok.value = String(value);
        syncPresetHighlight(value);
      });
      presetRow.appendChild(chip);
    });
    pane.appendChild(presetRow);
    pane.appendChild(el("p", "task-hint task-hint-note", "调小省钱、调大防截断。预设可一键填充，也可直接手填任意值——真正能开多大取决于所选模型的最大输出 token，填超过它只会到「续写」接着写。"));

    function syncPresetHighlight(chosen) {
      presetRow.querySelectorAll(".task-preset-chip").forEach((chip) => {
        chip.classList.toggle("is-active", Number(chip.dataset.value) === chosen);
      });
    }
    syncPresetHighlight(Number(maxTok.value));
    maxTok.addEventListener("input", () => syncPresetHighlight(Number(maxTok.value)));

    const actions = el("div", "task-actions");
    const runBtn = el("button", "btn-primary", "生成");
    runBtn.type = "button";
    const contBtn = el("button", "btn-ghost", "补全截断");
    contBtn.type = "button";
    contBtn.hidden = true;
    contBtn.title = "输出被 token 上限截断时：接着预览里最后一句往下写，追加进预览（与「追加·剧本/灵感」两档无关）";
    const stopBtn = el("button", "btn-ghost", "停止");
    stopBtn.type = "button";
    stopBtn.hidden = true;
    const saveBtn = el("button", "btn-ghost", type ? "保存" + type.label + "段" : "保存到本集");
    saveBtn.type = "button";
    saveBtn.disabled = true;
    actions.append(runBtn, contBtn, stopBtn, saveBtn);
    pane.appendChild(actions);

    // 状态行：挪到按钮行下方（点「生成」视线就在这一带），带截断标记。
    const note = el("p", "task-info", "");
    pane.appendChild(note);
    // 所有状态写入走这里：tone 控色（run=蓝呼吸/ok=绿/bad=红），不传则回中性灰，避免残留上次颜色。
    const showNote = (text, tone) => {
      note.textContent = text;
      note.classList.toggle("is-run", tone === "run");
      note.classList.toggle("is-ok", tone === "ok");
      note.classList.toggle("is-bad", tone === "bad");
    };

    const preview = el("textarea", "task-preview");
    const PREVIEW_PH_DEFAULT = "生成结果先在这里预览——确认（可直接编辑）后点「保存到本集」才写盘。"
      + (task.skillGate
        ? (task.spec
          ? "出图规格已在上方下拉里确认，结果直接成稿、不再输出确认卡。"
          : "对应 skills「确认卡先于成稿」的门禁（剧本 skill 无确认卡，其余三张有）。")
        : "");
    preview.placeholder = type
      ? "本类生成结果先在这里预览——确认（可直接编辑）后点「保存」只替换 资产生图提示词.md 的「" + type.heading + "」段。出图规格已按页签确认，结果直接成稿。"
      : PREVIEW_PH_DEFAULT;
    preview.rows = 10;
    pane.appendChild(preview);

    // continueMode 卡三档：fresh 整篇（覆盖） / append 追加·剧本 / free 追加·灵感。
    // 联动 骨架/输入下拉选项/输入框占位/图片区显隐/保存按钮文案/预览提示/就绪说明。
    function applyMode(mode) {
      cardMode = mode;
      const isAppend = mode === "append" || mode === "free";
      modeRow.querySelectorAll(".task-mode-chip").forEach((c) => c.classList.toggle("is-active", c.dataset.value === mode));
      const wantTpl = isAppend ? task.continueTemplate : task.template;
      if (tplSel.hasOption(wantTpl)) tplSel.value = wantTpl;
      // 输入下拉：free 档禁用（不读任何文件）；append/fresh 档只列本卡白名单文件，fresh 默认选 task.input。
      const epFiles = currentEpisode();
      const allowed = task.inputs || EP_FILE_NAMES;
      const fileItems = EP_FILE_NAMES
        .filter((n) => allowed.includes(n) && epFiles?.files.has(n))
        .map((n) => ({ value: n, label: n }));
      if (mode === "free") {
        shared.inputSel.setOptions([{ value: FREE_INPUT, label: "（不读输入 · 纯按本段灵感）" }]);
        shared.inputSel.value = FREE_INPUT;
        shared.inputSel.disabled = true;
      } else {
        shared.inputSel.disabled = false;
        // 缺 task.input（剧本.md）时放「（缺 X）」占位并选中，不偷抓第一项文件（原文.md）。
        const hasInput = fileItems.some((it) => it.value === task.input);
        shared.inputSel.setOptions(
          !hasInput && task.input
            ? [{ value: "", label: `（缺 ${task.input}）` }, ...fileItems]
            : fileItems.length ? fileItems : [{ value: "", label: "（本集还没有文件）" }],
        );
        if (shared.inputSel.hasOption(task.input)) shared.inputSel.value = task.input;
        else if (task.input) shared.inputSel.value = "";
      }
      extra.placeholder = mode === "free"
        ? "你的灵感（主要来源）：一段全新的戏——谁、在哪、做什么、说到哪句；接戏口径/时长也写这里。"
        : mode === "append"
          ? "本段输入（可选）：接下来发生什么——谁、在哪、做什么、说到哪句；接戏口径/时长也写这里。留空则纯按输入剧本/图片续写。"
          : EXTRA_PH;
      extra.rows = isAppend ? 5 : 2;
      // 传图三档都可用（整篇也吃参考图：客户给的构图/站位照要能一起喂）。
      saveBtn.textContent = isAppend ? "追加到分镜" : "保存到本集";
      preview.placeholder = isAppend
        ? "这里只放新增的 H3-UNIT 单元（可直接编辑）——确认后点「追加到分镜」接到 H3分镜.md 末尾，旧单元不动。撞号会提示。"
        : PREVIEW_PH_DEFAULT;
      updateModeNote();
    }
    // 就绪说明随模式变（continueMode 卡不走 genCard 的一次性 setNote）。
    function updateModeNote() {
      const ep = currentEpisode();
      if (cardMode === "free") {
        showNote(ep?.files.has(task.output)
          ? `追加·灵感：不读剧本，纯按「本段输入」/图片写全新单元接到 ${task.output} 尾部（编号顺延、保存＝追加）`
          : `本集还没有 ${task.output}——先切「整篇（覆盖）」出首篇，再回来用追加·灵感加单元。`);
      } else if (cardMode === "append") {
        showNote(ep?.files.has(task.output)
          ? `追加·剧本：前文取 ${task.output} 尾部，按输入 ${shared.inputSel.value || "（未选）"} 从已分镜场次之后逐场往后推，保存＝追加（旧单元不动）`
          : `本集还没有 ${task.output}——先切「整篇（覆盖）」出首篇，再回来用追加·剧本。`);
      } else {
        showNote(ep?.files.has(shared.inputSel.value)
          ? `整篇（覆盖）：按输入 ${shared.inputSel.value} 从零写整篇，保存覆盖 ${task.output}`
          : `缺 ${task.input}——先完成上游环节（导入/转剧本）。`);
      }
    }
    if (task.continueMode) applyMode("fresh");

    let controller = null;

    // 从 H3分镜.md 全文切「尾部前文」：始终含最后一个完整 ## H3-UNIT，再往前累加到 ~maxChars。
    // 单元是平铺块（parseH3 逐 ## H3-UNIT 起新单元），按单元边界切最稳，不切断代码块。
    function h3Tail(text, maxChars = 12000) {
      const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
      const idx = [];
      lines.forEach((ln, i) => { if (/^##\s+H3-UNIT-/.test(ln.trim())) idx.push(i); });
      if (!idx.length) return "";
      const blocks = idx.map((start, k) => {
        const end = k + 1 < idx.length ? idx[k + 1] : lines.length;
        return lines.slice(start, end).join("\n");
      });
      let tail = blocks[blocks.length - 1];
      for (let k = blocks.length - 2; k >= 0 && tail.length < maxChars; k--) {
        tail = blocks[k] + "\n" + tail;
      }
      return tail.trim();
    }

    // 收集本次生成的上下文（system/user/maxTokens/images），供「续写」复用同一输入接着生成。
    async function buildContext() {
      if (!GEN) { toast("生成层未加载", true); return null; }
      if (!state.token || !state.activeEp) { toast("先选择项目与本集", true); return null; }
      const info = GEN.previewConfig();
      if (!info.ready) { toast("文本 API 未就绪：" + (info.missing[0] || ""), true); return null; }
      const tpl = GEN.templateById(tplSel.value);
      if (!tpl) { toast("骨架模板缺失", true); return null; }
      const maxTokens = Math.max(1024, Number(maxTok.value) || GEN_MAX_TOKENS_DEFAULT);

      // 追加两档（append＝追加·剧本 / free＝追加·灵感）：前文＝输出文件尾部；
      // append 读输入剧本当逐场来源，free 不读输入纯按本段灵感/图片。
      if (task.continueMode && (cardMode === "append" || cardMode === "free")) {
        let tailText = "";
        try {
          tailText = h3Tail((await FS.readText(state.token, `剧集/${state.activeEp}/${task.output}`)).text);
        } catch (_) { tailText = ""; }
        if (!tailText) { toast(`本集还没有 ${task.output}——先用「整篇（覆盖）」出首篇，再切追加档`, true); return null; }
        const freeMode = cardMode === "free";
        let contInputText = "";
        if (!freeMode && shared.inputSel.value) {
          try {
            contInputText = (await FS.readText(state.token, `剧集/${state.activeEp}/${shared.inputSel.value}`)).text;
          } catch (error) { toast("读取输入失败：" + (error?.message || error), true); return null; }
        }
        const desc = extra.value.trim();
        if (freeMode ? (!desc && !pickedImages.length) : (!contInputText && !desc && !pickedImages.length)) {
          toast(freeMode ? "「追加·灵感」至少写一段「本段输入」或传图" : "「追加·剧本」至少给一样：输入文件、本段描述或图片", true); return null;
        }
        if (desc.length + tailText.length + contInputText.length > 40000) {
          toast("本段描述 + 前文 + 输入文件过长：精简本段描述或换更短的输入", true); return null;
        }
        let refText = "";
        let refRemoved = 0;
        if (shared.refSel && shared.refSel.value && shared.refSel.value !== shared.inputSel.value) {
          try {
            const raw = (await FS.readText(state.token, `剧集/${state.activeEp}/${shared.refSel.value}`)).text;
            const fr = await filterRefByDisabled(state.activeEp, shared.refSel.value, raw);
            refText = fr.text; refRemoved = fr.removed;
          } catch (_) { refText = ""; }
        }
        const userParts = [];
        if (desc) userParts.push("【本段剧情/画面描述】\n" + desc);
        userParts.push("【已有分镜尾部（前文，勿重复输出）】\n" + tailText);
        if (contInputText.trim()) {
          userParts.push(
            `【剧本来源：${state.activeEp}/${shared.inputSel.value}】\n${contInputText}\n`
              + "续写场次以这份剧本为准：从前文最后一个 `- 来源：SC-…` 之后那场开始逐场往后推，已分镜过的场次一律不写。",
          );
        }
        if (refText.trim()) userParts.push(`【参考：${state.activeEp}/${shared.refSel.value}】\n${refText}`);
        // 附带已采用图：素材＝本段描述 + 前文 + 输入剧本（决定这集要拍谁）。
        // 手动照片已占的字节先扣掉——两路共用同一份请求体预算（代理 4MiB）。
        let adopted = null;
        if (task.attachAdopted && attachAdopted) {
          const source = [desc, tailText, contInputText].filter(Boolean).join("\n");
          try { adopted = await collectAdoptedForBoard(state.activeEp, source, null, MAX_TOTAL_B64 - totalB64()); } catch (_) { adopted = null; }
        }
        if (adopted && adopted.rows.length) {
          userParts.push(adopted.manifest);
          userParts.push(
            "【附带图与既有照片的用法】附带图按清单序号即 `<Picture 1..N>`：单元「参考图：」行按上面的 IMG-ID 登记顺序与用途；"
              + "`<Subject N>` 外观以附带图为准，不要按视觉设定重写图上已有的细节。",
          );
        }
        if (task.injectVoice) {
          const vb = await voiceBindingBlock(state.activeEp, (adopted && adopted.rows || []).map((r) => r.id));
          if (vb) userParts.push(vb);
        }
        if (pickedImages.length) {
          userParts.push(`【参考图说明】随本消息另附 ${pickedImages.length} 张照片（排在已采用图之后），按构图/站位/光线/服装状态参考写进新单元；若补充要求显式指定某张图作某资产的身份图（如「图1＝陈诚，外观以此为准」），以补充要求为准。`);
        }
        userParts.push(
          "只输出紧接前文之后的新增 H3-UNIT 单元：编号从最后一个已有单元之后顺延、绝不重复前文、"
            + "第 1 刀承接前文最后一刀的姿态与状态。从 `## H3-UNIT-` 直接开始，不要写文件头或过渡语。",
        );
        return {
          system: tpl.content,
          user: userParts.join("\n\n"),
          maxTokens,
          model: info.model, refRemoved,
          images: [...(adopted ? adopted.images : []), ...pickedImages.map((im) => im.dataUrl)],
          adoptedNote: adopted && adopted.rows.length ? `已附带 ${adopted.rows.length} 张采用图${adopted.dropped ? `（超量略过 ${adopted.dropped} 张）` : ""}` : "",
        };
      }

      if (!shared.inputSel.value) { toast("没有可用输入文件", true); return null; }
      let inputText;
      try {
        inputText = (await FS.readText(state.token, `剧集/${state.activeEp}/${shared.inputSel.value}`)).text;
      } catch (error) {
        toast("读取输入失败：" + (error?.message || error), true);
        return null;
      }
      if (!inputText.trim()) { toast("输入文件是空的", true); return null; }
      // 视觉设定禁用 → 过滤喂 AI 的输入：生成时现写一份去掉禁用条目的 视觉设定-启用.md 直接喂它。
      // 仅本卡（filterVisualDisabled）且输入确为 视觉设定.md 时生效；选 剧本.md 时无视觉条目、跳过。
      let usedInputName = shared.inputSel.value;
      let filteredCount = 0;
      if (task.filterVisualDisabled && shared.inputSel.value === "视觉设定.md") {
        const disabled = await readDisabledAssets(state.activeEp);
        const visualIds = [...disabled].filter((id) => !/^IMG-/.test(id)); // 只取视觉 ID（生图 tab 禁的 IMG- 与这无关）
        if (visualIds.length) {
          const filtered = RENDER.filterVisualDisabled(inputText, new Set(visualIds));
          if (!filtered.text.trim()) { toast("视觉设定条目已全部禁用，没有可生成的输入", true); return null; }
          try {
            await FS.writeText(state.token, `剧集/${state.activeEp}/视觉设定-启用.md`, filtered.text);
          } catch (_) { /* 落盘失败不拦生成：内容仍喂内存过滤版，只是看不到中间文件 */ }
          inputText = filtered.text;
          usedInputName = "视觉设定-启用.md";
          filteredCount = filtered.removed;
        }
      }
      if (inputText.length > 40000) {
        toast(`输入 ${inputText.length.toLocaleString()} 字过长：单次生成放不下，请先拆分（如按场次切 原文.md）。`, true);
        return null;
      }
      let refText = "";
      let refRemoved = 0;
      if (shared.refSel && shared.refSel.value && shared.refSel.value !== shared.inputSel.value) {
        try {
          const raw = (await FS.readText(state.token, `剧集/${state.activeEp}/${shared.refSel.value}`)).text;
          const fr = await filterRefByDisabled(state.activeEp, shared.refSel.value, raw);
          refText = fr.text; refRemoved = fr.removed;
        } catch (_) { refText = ""; }
      }

      const userParts = [];
      if (extra.value.trim()) userParts.push("【补充要求】\n" + extra.value.trim());
      if (type) {
        userParts.push(
          "【本次范围】只出「" + type.group + "」类资产，其它类型（人物/生物/场景/道具里不属于本类的）一律不要输出条目。\n"
            + "成稿从第一条 `## IMG-` 条目直接开始：不要写文件大标题，也不要写任何 `# ` 一级分节标题（分段标题由界面保存时写入）。",
        );
      }
      if (specPicker) {
        const lines = specPicker.read().map((item) => `- ${item.label}：${item.brief}`);
        userParts.push(
          "【已确认的出图规格】（创作者已在界面选定，等同确认卡已过，不要再输出确认卡、不要再询问）：\n"
            + lines.join("\n"),
        );
      }
      userParts.push(`【输入：${state.activeEp}/${usedInputName}】\n${inputText}`);
      if (refText.trim()) userParts.push(`【参考：${state.activeEp}/${shared.refSel.value}】\n${refText}`);
      // 附带已采用图（fresh 档）：素材＝输入正文 + 参考，决定整集要拍谁。手动照片先扣额度。
      let adopted = null;
      if (task.attachAdopted && attachAdopted) {
        const source = [inputText, refText, extra.value.trim()].filter(Boolean).join("\n");
        try { adopted = await collectAdoptedForBoard(state.activeEp, source, null, MAX_TOTAL_B64 - totalB64()); } catch (_) { adopted = null; }
      }
      if (adopted && adopted.rows.length) {
        userParts.push(adopted.manifest);
        userParts.push(
          "【附带图用法】附带图按清单序号即 `<Picture 1..N>`：每单元「参考图：」行按上面的 IMG-ID 登记顺序与用途；"
            + "`<Subject N>` 的「主体映射」行写成 `<Subject N>` = 角色名 = `IMG-…` = `<Picture N>`；"
            + "外观以附带图为准，视觉设定只补图上拍不到的设定（如画外信息、动作意图）。",
        );
      }
      if (task.injectVoice) {
        const vb = await voiceBindingBlock(state.activeEp, (adopted && adopted.rows || []).map((r) => r.id));
        if (vb) userParts.push(vb);
      }
      if (pickedImages.length) {
        userParts.push(
          `【参考图说明】随本消息另附 ${pickedImages.length} 张照片（排在已采用图之后，不占清单序号）：`
            + "按构图/站位/光线/服装状态参考写进对应单元，不当成某个资产的身份图、不写进主体映射的 IMG-ID 绑定；"
            + "若补充要求显式指定某张图作某资产的身份图（如「图1＝陈诚，外观以此为准」），以补充要求为准，"
            + "该图按「图N」在主体映射里绑定，但不占用清单 `<Picture>` 序号。",
        );
      }
      userParts.push("请按骨架格式输出完整成稿，只输出成稿正文本身。");

      return {
        system: tpl.content, user: userParts.join("\n\n"), maxTokens, model: info.model, filteredCount, refRemoved,
        images: [...(adopted ? adopted.images : []), ...pickedImages.map((im) => im.dataUrl)],
        adoptedNote: adopted && adopted.rows.length ? `已附带 ${adopted.rows.length} 张采用图${adopted.dropped ? `（超量略过 ${adopted.dropped} 张）` : ""}` : "",
      };
    }

    // mode="fresh" 整篇重写替换预览；mode="resume" 以现有预览为前文接着写并追加。
    async function runGen(mode) {
      const ctx = await buildContext();
      if (!ctx) return;
      let user = ctx.user;
      if (mode === "resume") {
        const tail = preview.value.trim();
        if (!tail) { toast("预览是空的，无法续写", true); return; }
        user = ctx.user + "\n\n【已成稿前文（勿重复，从最后一句之后接着写，保持格式与编号连续）】\n"
          + tail + "\n\n请从中断处继续输出成稿正文，只输出续写部分。";
      }
      controller = new AbortController();
      runBtn.disabled = true;
      contBtn.disabled = true;
      stopBtn.hidden = false;
      showNote(`正在${mode === "resume" ? "续写" : "生成"}${type ? "「" + type.label + "」" : ""}（${ctx.model || ""}，上限 ${ctx.maxTokens.toLocaleString()} token）${ctx.filteredCount ? `——已过滤禁用 ${ctx.filteredCount} 条，喂 视觉设定-启用.md` : ""}${ctx.refRemoved ? `——参考已过滤禁用 ${ctx.refRemoved} 条` : ""}${ctx.adoptedNote ? "——" + ctx.adoptedNote : ""}…`, "run");
      try {
        const result = await GEN.generate({ system: ctx.system, user, maxTokens: ctx.maxTokens, signal: controller.signal, images: ctx.images || [] });
        if (mode === "resume") preview.value = preview.value.trimEnd() + "\n" + result.content;
        else preview.value = result.content;
        saveBtn.disabled = false;
        contBtn.hidden = false;
        if (result.finishReason === "length") {
          showNote(`✂ 已截断：输出撞到 ${ctx.maxTokens.toLocaleString()} token 上限——点「补全截断」接着写，或调大上限后重新生成。`, "bad");
          toast("输出被截断（到 token 上限），点「补全截断」接着生成", true);
        } else if (result.finishReason === "stop") {
          // 上游明说写完了才打 ✓；finish_reason 缺失/异常只报中性，不假装判定过。
          showNote(`✓ 未截断：生成完成（${result.model}）——检查/编辑后点「${saveBtn.textContent}」`, "ok");
        } else {
          showNote(`生成完成（${result.model}），上游未报 finish_reason${result.finishReason ? "（实为 " + result.finishReason + "）" : ""}——只保证没撞 token 上限，结尾是否完整请自查。`);
        }
      } catch (error) {
        if (error?.name === "AbortError") showNote("已停止，未写入任何内容。", "bad");
        else {
          showNote("生成失败：" + (error?.message || error), "bad");
          toast("生成失败：" + (error?.message || error), true);
        }
      } finally {
        controller = null;
        runBtn.disabled = false;
        contBtn.disabled = false;
        stopBtn.hidden = true;
      }
    }

    runBtn.addEventListener("click", () => runGen("fresh"));
    contBtn.addEventListener("click", () => runGen("resume"));
    stopBtn.addEventListener("click", () => { if (controller) controller.abort(); });

    saveBtn.addEventListener("click", async () => {
      const content = preview.value.trim();
      if (!content) { toast("预览是空的，没有可保存的内容", true); return; }
      const entry = currentEpisode();
      if (!entry) { toast("先选择本集", true); return; }
      const outName_ = outName();
      const rel = `剧集/${state.activeEp}/${outName_}`;
      // 03 分镜：写盘前按每单元主体映射的 IMG-ID 现查 02 音色绑定，注入「- 参考音色：」行（绑了才写、解绑删）。
      // 读绑定失败退原文（不拦保存）。saveContent 无注入时恒等 content，其它卡零影响。
      let saveContent = content;
      if (task.injectVoice) {
        try {
          const ids = [...content.matchAll(/IMG-[A-Z0-9][A-Z0-9-]*/g)].map((m) => m[0]);
          saveContent = RENDER.injectVoiceLines(content, await voiceBindsMap(state.activeEp, ids));
        } catch (_) { saveContent = content; }
      }
      // 追加模式（按剧本/自由灵感）：读旧文 → 查单元 ID 撞号 → 追加写回。绝不 renderDesk（会抹其它卡预览）。
      if (task.continueMode && (cardMode === "append" || cardMode === "free")) {
        const newUnits = RENDER.parseH3(saveContent).units;
        if (!newUnits.length) { toast("预览里没有解析出 H3-UNIT 单元，检查格式后再保存", true); return; }
        saveBtn.disabled = true;
        try {
          let oldText = "";
          try { oldText = (await FS.readText(state.token, rel)).text; } catch (_) { oldText = ""; }
          const oldIds = new Set(RENDER.parseH3(oldText).units.map((u) => u.id));
          const clash = newUnits.filter((u) => oldIds.has(u.id)).map((u) => u.id);
          if (clash.length && !window.confirm(`新单元 ID 与已有分镜撞号：${clash.join("、")}。\n仍要追加？（会生成两张同 ID 卡，下游 job 会歧义）`)) {
            saveBtn.disabled = false;
            return;
          }
          const next = (oldText.trimEnd() ? oldText.trimEnd() + "\n\n" : "") + saveContent.trim() + "\n";
          await FS.writeText(state.token, rel, next);
          await rescanEpisodeFiles(state.activeEp);
          toast(`已追加 ${newUnits.length} 个新单元 → ${rel}`);
          showNote(`已追加 ${newUnits.length} 个 H3-UNIT（${newUnits.map((u) => u.id).join("、")}）；切下方「H3 分镜工作台」可见。`, "ok");
          refreshViewMissing();
        } catch (error) {
          toast("保存失败：" + (error?.message || error), true);
        } finally { saveBtn.disabled = false; }
        return;
      }
      if (!type) {
        // 传统单页签：整篇覆盖，行为与旧版一致。
        if (entry.files.has(outName_) && !window.confirm(`${rel} 已存在，覆盖？`)) return;
        saveBtn.disabled = true;
        try {
          await FS.writeText(state.token, rel, saveContent + "\n");
          await rescanEpisodeFiles(state.activeEp);
          toast(`已保存 ${rel}`);
          renderDesk();
        } catch (error) {
          toast("保存失败：" + (error?.message || error), true);
        } finally { saveBtn.disabled = false; }
        return;
      }
      // 类型页签：读最新文件 → 只替换本类段 → 写回。绝不调 renderDesk
      //（重建整面板会抹掉其它页签没保存的预览）。
      saveBtn.disabled = true;
      try {
        let oldText = "";
        try { oldText = (await FS.readText(state.token, rel)).text; } catch (_) { oldText = ""; }
        if (oldText.includes("# " + type.heading) && !window.confirm(`文件里已有「${type.heading}」段，替换它（其它类型段落不受影响）？`)) {
          saveBtn.disabled = false;
          return;
        }
        const next = RENDER.mergePromptSections(oldText, type.heading, content);
        await FS.writeText(state.token, rel, next);
        await rescanEpisodeFiles(state.activeEp);
        toast(`已保存「${type.label}」段 → ${rel}`);
        showNote(`已写入「${type.heading}」段（${RENDER.parseAssetPrompts(content).items.length} 个 IMG 条目）；切下方「生图提示词 / 资产确认台」页签可见。`, "ok");
        refreshViewMissing();
      } catch (error) {
        toast("保存失败：" + (error?.message || error), true);
      } finally { saveBtn.disabled = false; }
    });

    return {
      el: pane,
      type,
      setNote: (text) => showNote(text),
      specPicks: specPicker ? specPicker.picks : {},
    };
  }

  // 分段保存后的局部刷新：只重算查看区 tab 的「缺」标记，不重建页签卡。
  // 当前文件视图正显示着时重新加载内容（保存后看到最新条目）。
  function refreshViewMissing() {
    const tabs = document.querySelector(".view-tabs");
    if (tabs) {
      const ep = currentEpisode();
      tabs.querySelectorAll(".file-tab").forEach((tab) => {
        const def = (PHASE_VIEWS[state.phase] || []).find((v) => v.name === tab.dataset.viewName);
        if (!def) return;
        // 非文件 tab（确认台/出片）不打「缺」（与 viewSection 建 tab 时同口径）。
        const exists = isNonFileView(def.render) ? true : ep?.files.has(def.name);
        tab.innerHTML = escapeHtml(def.label) + (exists ? "" : ' <span class="missing">· 缺</span>');
      });
    }
    const host = document.querySelector(".view-host");
    if (host && state.phase === "assets" && (state.activeView === "资产生图提示词.md" || state.activeView === "资产确认台")) {
      loadView(host);
    }
    // 出片/H3分镜/手动出片落盘后重读当前集（采用状态从文件系统派生，重渲即最新）。
    if (host && state.phase === "board" && (state.activeView === "出片" || state.activeView === "手动出片" || state.activeView === "H3分镜.md")) {
      loadView(host);
    }
  }

  /* ---- 阶段查看区（复用专用渲染器） ---- */
  function noEpHint() {
    return isManualMode()
      ? "<strong>还没有剧集</strong>点上方「＋ 新建一集」先建一集。"
      : "<strong>还没有剧集</strong>先在上方导入小说。";
  }
  function viewSection() {
    const views = activeViews(state.phase);
    const wrap = el("div", "view-section");
    if (!currentEpisode()) {
      wrap.appendChild(el("div", "file-note", noEpHint()));
      return wrap;
    }
    if (!state.activeView || !views.some((v) => v.name === state.activeView)) {
      const first = views.find((v) => currentEpisode().files.has(v.name));
      state.activeView = (first || views[0]).name;
    }
    const host = el("div", "view-host");
    if (views.length > 1) {
      const tabs = el("div", "view-tabs");
      views.forEach((v) => {
        // 非文件 tab（确认台/出片）不做「缺」标记；其余按文件是否存在打「缺」。
        const exists = isNonFileView(v.render) ? true : currentEpisode().files.has(v.name);
        const tab = el("button", "file-tab" + (v.name === state.activeView ? " is-active" : ""));
        tab.type = "button";
        tab.dataset.viewName = v.name;
        tab.innerHTML = escapeHtml(v.label) + (exists ? "" : ' <span class="missing">· 缺</span>');
        tab.addEventListener("click", () => {
          // 只切查看区：旧版这里走 renderDesk() 重建整面板，会把上方正在生成的卡
          // 一起重建成空白（生成结果写进已脱离文档的旧 DOM）。文件集合没变，无需重建。
          if (v.name === state.activeView) return;
          state.activeView = v.name;
          tabs.querySelectorAll(".file-tab").forEach((t) => t.classList.toggle("is-active", t === tab));
          loadView(host);
        });
        tabs.appendChild(tab);
      });
      wrap.appendChild(tabs);
    }
    wrap.appendChild(host);
    loadView(host);
    return wrap;
  }

  async function loadView(host) {
    const views = activeViews(state.phase);
    const def = views.find((v) => v.name === state.activeView) || views[0];
    const ep = currentEpisode();

    // 确认台：非文件 tab，读同集的 资产生图提示词.md 当数据源，不走「缺文件」拦截。
    if (def.render === "confirm") {
      if (!ep) {
        host.replaceChildren(el("div", "file-note", noEpHint()));
        return;
      }
      // 手动模式：缺文件也进空态（「＋ 新增卡片」可手动建），不硬拦。
      if (!ep.files.has("资产生图提示词.md") && !isManualMode()) {
        host.replaceChildren(el("div", "file-note", `<strong>本集还没有 资产生图提示词.md</strong>资产生成卡切到「生图提示词」模式跑一次生成 IMG 条目后，这里就能出图与采用。`));
        return;
      }
      host.replaceChildren(el("div", "file-note", "正在整理资产…"));
      let text = "";
      if (ep.files.has("资产生图提示词.md")) {
        try {
          text = (await FS.readText(state.token, `剧集/${ep.name}/资产生图提示词.md`)).text;
        } catch (error) {
          host.replaceChildren(el("div", "file-note", `<strong>读取失败</strong>${escapeHtml(error.message || error)}`));
          return;
        }
      }
      renderConfirm(host, text);
      return;
    }

    // 出片：非文件 tab，数据源是本集 H3分镜.md 的单元；H3分镜.md 没就绪时先提示去分镜。
    if (def.render === "video") {
      if (!ep) {
        host.replaceChildren(el("div", "file-note", noEpHint()));
        return;
      }
      if (!ep.files.has("H3分镜.md")) {
        host.replaceChildren(el("div", "file-note", "<strong>本集还没有 H3分镜.md</strong>「剧本转分镜」卡生成 H3 单元后，这里就能逐单元出片。"));
        return;
      }
      host.replaceChildren(el("div", "file-note", "正在读取 H3分镜.md 单元…"));
      let data;
      try {
        data = await FS.readText(state.token, `剧集/${ep.name}/H3分镜.md`);
      } catch (error) {
        host.replaceChildren(el("div", "file-note", `<strong>读取失败</strong>${escapeHtml(error.message || error)}`));
        return;
      }
      await renderVideoConfirm(host, data.text);
      return;
    }

    // 手动出片：非文件 tab，数据源是本集 手动分镜.md 的自建单元。
    // 与 video 分支的关键差别＝缺文件不拦：这页必须能从零开始（还没有任何手动卡是常态），
    // 读不到就传空文，让渲染器显示空态 +「＋ 新增单元」。
    if (def.render === "videoManual") {
      if (!ep) {
        host.replaceChildren(el("div", "file-note", noEpHint()));
        return;
      }
      let manualText = "";
      try {
        manualText = (await FS.readText(state.token, `剧集/${ep.name}/${MANUAL_BOARD_FILE}`)).text;
      } catch (error) {
        // 缺文件＝正常起点（还没有任何手动卡），传空文走空态；其余读取失败才拦。
        if (error?.name !== "NotFoundError") {
          host.replaceChildren(el("div", "file-note", `<strong>读取失败</strong>${escapeHtml(error.message || error)}`));
          return;
        }
      }
      await renderVideoConfirm(host, manualText, { manual: true });
      return;
    }

    host.replaceChildren(el("div", "file-note", "正在读取 " + escapeHtml(def.name) + "…"));
    // 手动模式生图提示词视图：缺文件不拦，传空文进 renderPrompts（那里给「＋ 新增条目」出口）。
    const manualPrompts = isManualMode() && def.render === "prompts";
    if (!ep?.files.has(def.name) && !manualPrompts) {
      host.replaceChildren(
        el("div", "file-note", `<strong>本集还没有 ${escapeHtml(def.name)}</strong>${missingHint(def.render)}`),
      );
      return;
    }
    let data = { text: "", lastModified: 0 };
    if (ep?.files.has(def.name)) {
      try {
        data = await FS.readText(state.token, `剧集/${ep.name}/${def.name}`);
      } catch (error) {
        host.replaceChildren(el("div", "file-note", `<strong>读取失败</strong>${escapeHtml(error.message || error)}`));
        return;
      }
    }
    if (def.render === "screenplay") renderScreenplay(host, data.text);
    else if (def.render === "h3") renderH3(host, data.text);
    else if (def.render === "visual") renderVisual(host, data.text, await readDisabledAssets(ep.name));
    else if (def.render === "prompts") renderPrompts(host, data.text, await readDisabledAssets(ep.name));
    else renderRaw(host, data.text, data.lastModified);
  }

  function renderRaw(content, text, lastModified) {
    content.replaceChildren();
    content.appendChild(el("p", "gen-hint", "纯文本预览 · 最后修改 " + fmtTime(lastModified)));
    content.appendChild(el("div", "file-raw", escapeHtml(text)));
  }

  function fmtTime(ts) {
    if (!Number.isFinite(ts) || ts <= 0) return "—";
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function missingHint(kind) {
    if (kind === "screenplay") return "在上方「小说转剧本」生成，确认后可保存到本集。";
    if (kind === "h3") return "在「分镜制作与出片」跑「剧本转分镜」，产出后自动按 H3-UNIT 渲染。";
    if (kind === "visual") return "在「资产提炼与出图」把资产生成卡切到「视觉设定」模式跑一次，产出后按人物/场景/道具分组显示。";
    if (kind === "prompts") return isManualMode()
      ? "点「＋ 新增条目」把第三方 AI 出的生图提示词粘贴进来（ID 建议按 IMG-CHAR/CREA/LOC/PROP 前缀，自动归类）。"
      : "「资产提炼与出图」把资产生成卡切到「生图提示词」模式跑一次（输入选 视觉设定.md，规格下拉选完直接生成），产出 IMG 项与可复制正文。";
    return "把文件放进本集目录后点上方刷新。";
  }

  /* ===== 剧本只读渲染 ===== */
  function renderScreenplay(content, text) {
    content.replaceChildren();
    const parsed = RENDER.parseScreenplay(text);
    const colors = RENDER.speakerColors(parsed);
    const stats = RENDER.countStats(parsed);

    const statBar = el("div", "sp-stats");
    statBar.innerHTML = [
      `<span class="sp-stat"><b>${stats.scenes}</b>场</span>`,
      `<span class="sp-stat"><b>${stats.dialogueLines}</b>句对白</span>`,
      `<span class="sp-stat"><b>${stats.voicedChars}</b>可发声字</span>`,
      `<span class="sp-stat"><b>~${stats.estSeconds}s</b>粗估时长</span>`,
    ].join("");
    content.appendChild(statBar);
    content.appendChild(el("p", "gen-hint", "时长为浏览器粗估（可发声字 ÷ 约 4.1），权威估算仍以 skills 的 duration_estimate 为准。"));

    if (parsed.title) content.appendChild(el("h2", "sp-title", escapeHtml(parsed.title)));

    parsed.blocks.forEach((block) => {
      if (block.type === "scene") content.appendChild(renderScene(block, colors));
      else content.appendChild(renderBlock(block, colors, null));
    });
  }

  function renderScene(scene, colors) {
    const card = el("div", "scene");
    const head = el("div", "scene-head");
    head.appendChild(el("span", "scene-id", escapeHtml(scene.id)));
    if (scene.intExt) head.appendChild(el("span", "scene-intext", escapeHtml(scene.intExt)));
    if (scene.place) head.appendChild(el("span", "scene-place", escapeHtml(scene.place)));
    if (scene.time) head.appendChild(el("span", "scene-time", escapeHtml(scene.time)));
    head.appendChild(el("span", "scene-caret", '<svg class="icon"><use href="#s-icon-script"></use></svg>'));
    head.addEventListener("click", () => card.classList.toggle("is-collapsed"));
    card.appendChild(head);

    const bodyEl = el("div", "scene-body");
    if (!scene.blocks.length) bodyEl.appendChild(el("div", "blk blk-action", "（本场暂无正文）"));
    scene.blocks.forEach((block) => bodyEl.appendChild(renderBlock(block, colors, scene)));
    card.appendChild(bodyEl);
    return card;
  }

  function renderBlock(block, colors) {
    if (block.type === "dialogue") {
      const tone = colors.get(block.speaker) ?? 0;
      const node = el("div", `blk blk-dialogue s${tone}`);
      node.appendChild(el("span", "dlg-speaker", escapeHtml(block.speaker)));
      if (block.cue) node.appendChild(el("span", "dlg-cue", "（" + escapeHtml(block.cue) + "）"));
      node.appendChild(el("span", "dlg-line", escapeHtml(block.line)));
      return node;
    }
    if (block.type === "tag") {
      const node = el("div", `blk blk-tag tag-${escapeHtml(block.tag)}`);
      node.appendChild(el("span", "tag-badge", escapeHtml(block.tag)));
      node.appendChild(el("span", "tag-text", escapeHtml(block.text)));
      return node;
    }
    if (block.type === "heading") {
      return el("div", "blk blk-heading", escapeHtml(block.text));
    }
    return el("div", "blk blk-action", escapeHtml(block.text));
  }

  /* ===== 分镜工作台：H3-UNIT 结构化 ===== */
  function renderH3(content, text) {
    content.replaceChildren();
    const { units, stats } = RENDER.parseH3(text);

    const statBar = el("div", "sp-stats");
    statBar.innerHTML = [
      `<span class="sp-stat"><b>${stats.units}</b>单元</span>`,
      `<span class="sp-stat"><b>${stats.shots}</b>镜</span>`,
      `<span class="sp-stat${stats.over ? " is-warn" : ""}"><b>${stats.over}</b>时长越界</span>`,
      `<span class="sp-stat${stats.missingPrompt ? " is-warn" : ""}"><b>${stats.missingPrompt}</b>缺正文块</span>`,
      `<span class="sp-stat${stats.truncated.length ? " is-warn" : ""}"><b>${stats.truncated.length}</b>截断</span>`,
    ].join("");
    content.appendChild(statBar);
    content.appendChild(el("p", "gen-hint", "越界=单元时长不在 4–15 秒。结构校验权威在 skills 的 validate_h3_storyboard.py，这里只做即时反馈。"));

    if (!units.length) {
      content.appendChild(el("div", "file-note", "<strong>没解析出 H3-UNIT 单元</strong>确认文件用「## H3-UNIT-EPxxx-nnx · 标题」的单元标题。原文预览："));
      content.appendChild(el("div", "file-raw", escapeHtml(text)));
      return;
    }

    if (stats.truncated.length) {
      const bar = el("div", "h3-alert");
      bar.innerHTML = `<strong>${stats.truncated.length} 个单元输出被截断</strong>代码块未闭合、正文停在半句（多半撞了模型输出上限）——点下方该单元卡<strong>标题行右侧的「修复截断」</strong>，自动续写并写回文件（≠ 上方生成卡的「补全截断」，那个只接着当前预览写、读不到已存盘文件）。`;
      content.appendChild(bar);
    }

    units.forEach((unit) => content.appendChild(renderH3Unit(unit, text)));
  }

  // 对已存盘 H3 里的截断单元直接补全：文件前文 → 模型续写 → 截断单元替换写回。
  async function repairH3Unit(unitId, btn) {
    if (!GEN) { toast("生成层未加载", true); return; }
    const rel = `剧集/${state.activeEp}/H3分镜.md`;
    let oldText;
    try { oldText = (await FS.readText(state.token, rel)).text; } catch (error) { toast("读取失败：" + (error?.message || error), true); return; }
    const esc = unitId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const idx = oldText.search(new RegExp("^##\\s+" + esc + "\\b", "m"));
    if (idx < 0) { toast("文件里找不到该单元", true); return; }
    // 只切该单元自己的块（到下一个 ## H3-UNIT 或文件尾），后续单元原样保留。
    const nextIdx = oldText.slice(idx + 1).search(/^##\s+H3-UNIT-/m);
    const blockEnd = nextIdx < 0 ? oldText.length : idx + 1 + nextIdx;
    const block = oldText.slice(idx, blockEnd).replace(/\s+$/, "");
    const before = oldText.slice(0, idx).replace(/\s+$/, "");
    const after = oldText.slice(blockEnd);
    const tpl = GEN.templateById("builtin-h3-continue");
    if (!tpl) { toast("续写骨架模板缺失", true); return; }
    const maxTokens = Math.max(1024, Number(document.querySelector(".task-maxtok")?.value) || GEN_MAX_TOKENS_BOARD);
    btn.disabled = true;
    btn.textContent = "补全中…";
    const controller = new AbortController();
    const stop = el("button", "h3-fix-btn", "停止");
    stop.type = "button";
    stop.addEventListener("click", () => controller.abort(), { once: true });
    btn.closest(".h3-head")?.appendChild(stop);
    try {
      const result = await GEN.generate({
        signal: controller.signal,
        system: tpl.content,
        user: (before ? "【前文（勿重复输出）】\n" + h3TailPublic(before) + "\n\n" : "")
          + "【待补全单元（正文在末尾撞输出上限被截断）】\n" + block + "\n\n"
          + "从上面最后一个字符被截断处直接继续，只补全本单元的剩余内容：补完未闭合的 ``` 代码块（写完后闭合），"
          + "缺「### 中文对照」就接着补上。禁止输出新的 ## H3-UNIT、禁止重复已有行、不要收尾客套话。从断点的下一个字符直接开始。",
        maxTokens,
      });
      let cont = String(result.content || "").replace(/^\n+/, "");
      if (!cont.trim()) throw new Error("模型没有返回内容");
      // 模型若把断句最后一行重复了一遍，去重一次。
      const lastLine = block.split("\n").pop().trim();
      const firstLine = cont.split("\n")[0].trim();
      if (lastLine && firstLine && lastLine === firstLine) cont = cont.split("\n").slice(1).join("\n");
      const join = (extra) => before + "\n\n" + block + "\n" + cont.trimEnd() + extra + "\n\n" + after.replace(/^\s*\n/, "");
      const base = RENDER.parseH3(oldText).units.length;
      let finalText = join("");
      let parsed = RENDER.parseH3(finalText);
      // 模型没触上限却仍标截断=大概率漏写了收尾 ```；试补一个，仅当能让该单元干净且单元数不减才采纳。
      if (parsed.stats.truncated.includes(unitId) && result.finishReason !== "length") {
        const tryClosed = join("\n```");
        const tp = RENDER.parseH3(tryClosed);
        if (tp.units.length >= base && !tp.stats.truncated.includes(unitId)) { finalText = tryClosed; parsed = tp; }
      }
      if (parsed.units.length < base) throw new Error("补全后单元数变少，未写回");
      await FS.writeText(state.token, rel, finalText);
      await rescanEpisodeFiles(state.activeEp);
      toast(parsed.stats.truncated.includes(unitId)
        ? `已续写写回 ${unitId}，仍未闭合——再点一次「修复截断」接着补`
        : `已补全写回 ${unitId}`);
      const host = document.querySelector(".view-host");
      if (host) loadView(host);
    } catch (error) {
      if (error?.name === "AbortError") toast("已停止，未写入");
      else toast("补全失败：" + (error?.message || error), true);
    } finally {
      btn.disabled = false;
      btn.textContent = "修复截断";
      stop.remove();
    }
  }

  // h3Tail 在 genCard 内是私有的；此处用同逻辑的浅封装（复用尾部 ~12K 控制 prompt 体积）。
  function h3TailPublic(text) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const idx = [];
    lines.forEach((ln, i) => { if (/^##\s+H3-UNIT-/.test(ln.trim())) idx.push(i); });
    if (!idx.length) return text;
    const blocks = idx.map((start, k) => {
      const end = k + 1 < idx.length ? idx[k + 1] : lines.length;
      return lines.slice(start, end).join("\n");
    });
    let tail = blocks[blocks.length - 1];
    for (let k = blocks.length - 2; k >= 0 && tail.length < 12000; k--) tail = blocks[k] + "\n" + tail;
    return tail;
  }

  // 手动出片接戏：取「当前单元前面 count 个单元」的尾部，让新第 1 刀承接上一幕结束的姿态/状态。
  // 当前单元还没落盘（续写新幕，文件里找不到它）→ 退而取文件最后 count 个单元当接戏锚点。
  // 命中首幕（前面没有单元）→ 返回空。累计到 maxChars 封顶，但最近一幕必带。
  function h3PrevUnitsTail(text, currentId, count = 2, maxChars = 12000) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const idx = [];
    lines.forEach((ln, i) => { if (/^##\s+H3-UNIT-/.test(ln.trim())) idx.push(i); });
    if (!idx.length) return "";
    const blocks = idx.map((start, k) => ({
      id: ((lines[start].match(/H3-UNIT-[^\s·]+/) || [""])[0] || "").toLowerCase(),
      text: lines.slice(start, k + 1 < idx.length ? idx[k + 1] : lines.length).join("\n"),
    }));
    const want = String(currentId || "").toLowerCase();
    const cut = blocks.findIndex((b) => b.id && b.id === want);
    if (cut === 0) return "";                       // 首幕：无前文可接
    const prev = cut > 0 ? blocks.slice(cut - count < 0 ? 0 : cut - count, cut)  // 命中：前面 count 块
      : blocks.slice(blocks.length - count < 0 ? 0 : blocks.length - count);     // 未命中（新幕）：最后 count 块
    let tail = "";
    for (let k = prev.length - 1; k >= 0; k--) {
      const next = prev[k].text + (tail ? "\n" + tail : "");
      if (tail && next.length > maxChars) break;    // 超量则不再往前加，最近一幕已保底
      tail = next;
    }
    return tail.trim();
  }

  // 外观锚：从《视觉设定.md》挑出本单元涉及的条目（人物/场景/道具），逐字喂给模型当外观唯一依据。
  // 匹配＝条目名出现在 matchText 里，或条目 ID 末段（如 CHENCHENG）命中（主体映射行的 IMG-CHAR-CHENCHENG 能牵上）。
  // 被禁条目跳过；无命中/读不到退空串（不拦生成）。
  async function h3VisualAnchorBlock(epName, matchText, maxChars = 6000) {
    if (!epName || !RENDER || !RENDER.parseVisualAssets) return "";
    let raw;
    try { raw = (await FS.readText(state.token, `剧集/${epName}/视觉设定.md`)).text; } catch (_) { return ""; }
    if (!raw.trim()) return "";
    const disabled = await readDisabledAssets(epName);
    const hay = String(matchText || "");
    const hayUp = hay.toUpperCase();
    const picked = [];
    RENDER.parseVisualAssets(raw).groups.forEach((g) => g.items.forEach((it) => {
      if (disabled.has(it.id)) return;
      const nm = String(it.name || "").trim();
      const tail = it.id.split("-").filter(Boolean).pop() || "";
      // 整名命中，或条目名前 2 字命中（「公寓客厅」↔正文「公寓门口」；2 字名时前 2 字＝全名，无副作用）。
      const hit = (nm.length >= 2 && (hay.includes(nm) || hay.includes(nm.slice(0, 2))))
        || (tail.length >= 3 && hayUp.includes(tail));
      if (hit) picked.push({ id: it.id, name: nm, cat: g.category, body: (it.bodyLines || []).join("\n").trim() });
    }));
    let out = "";
    for (const p of picked) {
      const seg = `【${p.cat}】${p.name ? p.name + "（" + p.id + "）" : p.id}\n${p.body}`;
      if (out && (out + "\n\n" + seg).length > maxChars) break;
      out = out ? out + "\n\n" + seg : seg;
    }
    return out;
  }

  function renderH3Unit(unit, fileText) {
    const card = el("div", "h3-unit");
    const head = el("div", "h3-head");
    head.appendChild(el("span", "h3-id", escapeHtml(unit.id)));
    if (unit.title) head.appendChild(el("span", "h3-title", escapeHtml(unit.title)));
    const sec = parseInt(String(unit.meta["时长"] || ""), 10);
    if (Number.isFinite(sec)) {
      const bad = sec < 4 || sec > 15;
      head.appendChild(el("span", "h3-dur" + (bad ? " is-bad" : ""), sec + " 秒" + (bad ? " ⚠" : "")));
    }
    if (unit.meta["模式"]) head.appendChild(el("span", "h3-mode", escapeHtml(unit.meta["模式"])));
    head.appendChild(el("span", "scene-caret", '<svg class="icon"><use href="#s-icon-script"></use></svg>'));
    head.addEventListener("click", () => card.classList.toggle("is-collapsed"));
    card.appendChild(head);

    const bodyEl = el("div", "h3-body");

    if (unit.shots.length) {
      const table = el("table", "shot-table");
      table.innerHTML = "<thead><tr><th>镜头</th><th>职责</th><th>景别/机位</th><th>声音/对白</th></tr></thead>";
      const tbody = el("tbody");
      unit.shots.forEach((shot) => {
        const tr = el("tr");
        tr.innerHTML =
          `<td class="st-id">${escapeHtml(shot.id)}${shot.title ? "<br><span class='st-name'>" + escapeHtml(shot.title) + "</span>" : ""}</td>` +
          `<td>${escapeHtml(shot.meta["职责"] || "")}</td>` +
          `<td>${escapeHtml(shot.meta["景别 / 机位 / 运镜"] || shot.meta["景别/机位/运镜"] || "")}</td>` +
          `<td>${escapeHtml(shot.meta["声音 / 对白"] || shot.meta["声音/对白"] || "")}</td>`;
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      bodyEl.appendChild(table);
    }

    const enBlock = unit.prompt ? copyBlock("H3 提示词（英文正文，整段投喂 H3）", unit.prompt, "en") : null;
    const zhBlock = unit.contrast ? copyBlock("中文对照", unit.contrast, "zh") : null;
    if (enBlock && zhBlock) {
      const cols = el("div", "h3-prompt-cols");
      cols.append(enBlock, zhBlock);
      bodyEl.appendChild(cols);
    } else {
      if (enBlock) bodyEl.appendChild(enBlock);
      else bodyEl.appendChild(el("p", "gen-hint", "本单元没解析出英文提示词块（### H3 提示词 下的 ```text 块）。"));
      if (zhBlock) bodyEl.appendChild(zhBlock);
    }
    card.appendChild(bodyEl);
    if (unit.truncated) {
      head.appendChild(el("span", "h3-dur is-bad", "已截断 ⚠"));
      const fix = el("button", "h3-fix-btn", "修复截断");
      fix.type = "button";
      fix.title = "直接读 H3分镜.md：接着本单元被截断的半句续写、补完就地写回（不动其他单元，无需预览）";
      fix.addEventListener("click", (event) => {
        event.stopPropagation();
        repairH3Unit(unit.id, fix);
      });
      head.appendChild(fix);
    }
    return card;
  }

  function copyBlock(label, text, lang) {
    const wrap = el("div", "copy-block" + (lang === "zh" ? " is-zh" : ""));
    const bar = el("div", "copy-bar");
    bar.appendChild(el("span", "copy-label", escapeHtml(label)));
    const btn = el("button", "copy-btn", "复制");
    btn.type = "button";
    btn.addEventListener("click", (event) => {
      event.stopPropagation();
      copyText(text, btn);
    });
    bar.appendChild(btn);
    wrap.appendChild(bar);
    wrap.appendChild(el("pre", "copy-pre", escapeHtml(text)));
    return wrap;
  }

  function copyText(text, btn) {
    const done = (ok) => {
      if (!btn) return;
      btn.textContent = ok ? "已复制" : "复制失败";
      window.setTimeout(() => { btn.textContent = "复制"; }, 1600);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => done(true), () => fallbackCopy(text, done));
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, done) {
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

  /* ===== 条目改名（ID 不动，只改中文名） ===== */
  // 关联（提示词↔视觉、确认台出图、03 参考框）全部按 ID，改名只动两份 .md 的标题名与
  // 总表中文名格；提示词文件里同条目标题是 IMG-<baseId>，有则同改、没有（还没生成）跳过。
  async function renameAssetNames(ep, baseId, newName, from) {
    const targets = [
      { rel: `剧集/${ep.name}/视觉设定.md`, id: baseId, must: from === "visual" },
      { rel: `剧集/${ep.name}/资产生图提示词.md`, id: "IMG-" + baseId, must: from === "prompts" },
    ];
    let touched = 0;
    for (const t of targets) {
      let text;
      try {
        text = (await FS.readText(state.token, t.rel)).text;
      } catch (_) {
        if (t.must) throw new Error("读不到 " + t.rel.split("/").pop());
        continue;
      }
      try {
        await FS.writeText(state.token, t.rel, RENDER.renameItemName(text, t.id, newName));
        touched++;
      } catch (error) {
        if (t.must) throw error; // 另一侧没这条（没生成过）不算失败
      }
    }
    return touched;
  }

  // 行内改名控件：点「改名」→ 名字变输入框 + 保存/取消。保存后调 after() 重渲视图。
  function nameEditorCell(baseId, current, ep, from, after) {
    const wrap = el("span", "ai-name-edit");
    const input = document.createElement("input");
    input.type = "text";
    input.className = "ai-name-input";
    input.value = current || "";
    input.placeholder = "条目中文名";
    input.maxLength = 40;
    const saveBtn = el("button", "btn-primary ai-name-save", "保存");
    saveBtn.type = "button";
    const cancelBtn = el("button", "btn-ghost ai-name-cancel", "取消");
    cancelBtn.type = "button";
    wrap.append(input, saveBtn, cancelBtn);
    wrap.addEventListener("click", (e) => e.stopPropagation()); // 别触发整行展开/收起
    const close = () => wrap.replaceWith(nameCell(baseId, current, ep, from, after));
    cancelBtn.addEventListener("click", close);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") saveBtn.click();
      else if (e.key === "Escape") close();
    });
    saveBtn.addEventListener("click", async () => {
      const next = input.value.trim();
      if (!next) { toast("名字不能为空", true); return; }
      if (next === (current || "")) { close(); return; }
      saveBtn.disabled = true;
      try {
        const n = await renameAssetNames(ep, baseId, next, from);
        toast(n > 1 ? `已改名 ${baseId}（视觉设定 + 生图提示词）` : `已改名 ${baseId}`);
        after();
      } catch (error) {
        toast("改名失败：" + (error?.message || error), true);
        saveBtn.disabled = false;
      }
    });
    window.setTimeout(() => input.focus(), 0);
    return wrap;
  }

  function nameCell(baseId, current, ep, from, after) {
    const cell = el("span", "ai-name-cell");
    cell.appendChild(el("span", "ai-name", escapeHtml(current || "")));
    const btn = el("button", "ai-rename", "改名");
    btn.type = "button";
    btn.title = "只改中文名，ID 不动（出图与跨文件关联都按 ID）；两份 .md 同步改";
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      cell.replaceWith(nameEditorCell(baseId, current, ep, from, after));
    });
    cell.appendChild(btn);
    return cell;
  }

  /* ===== 资产列表：视觉设定 ===== */
  function renderVisual(content, text, disabled = new Set()) {
    content.replaceChildren();
    const ep = currentEpisode();
    const parsed = RENDER.parseVisualAssets(text);
    const statBar = el("div", "sp-stats");
    const disabledCount = parsed.groups.reduce((n, g) => n + g.items.filter((i) => disabled.has(i.id)).length, 0);
    statBar.innerHTML =
      `<span class="sp-stat"><b>${parsed.total}</b>条目</span>` +
      `<span class="sp-stat"><b>${parsed.lookTotal}</b>造型变体</span>` +
      (disabledCount ? `<span class="sp-stat is-warn"><b>${disabledCount}</b>已禁用</span>` : "");
    content.appendChild(statBar);

    if (!parsed.total) {
      content.appendChild(el("div", "file-note", "<strong>没解析出资产条目</strong>条目标题要带 ID 前缀（<code>### CHAR-/LOOK-/CREA-/LOC- 或 SCENE-/PROP-</code>），分组标题写法不限。原文预览："));
      content.appendChild(el("div", "file-raw", escapeHtml(text)));
      return;
    }
    const reload = () => loadView(content);
    parsed.groups.forEach((group) => {
      const card = el("div", "asset-group");
      card.appendChild(el("h3", "ag-title", escapeHtml(group.category) + `<span class="ag-count">${group.items.length}</span>`));
      if (!group.items.length) {
        card.appendChild(el("p", "ag-empty", "本组暂无条目"));
      }
      group.items.forEach((item) => {
        // 条目可点开展设定正文（同「生图提示词」tab 的展开交互）。无正文不显 caret、不可点。
        const hasBody = !!(item.bodyLines && item.bodyLines.length);
        const off = disabled.has(item.id);
        const row = el("div", "asset-item" + (hasBody ? " is-expandable" : "") + (off ? " is-disabled" : ""));
        const head = el("div", "ai-head");
        head.appendChild(el("span", "ai-id", escapeHtml(item.id)));
        head.appendChild(nameCell(item.id, item.name, currentEpisode(), "visual", () => loadView(content)));
        if (item.looks.length) {
          const looks = el("span", "ai-looks");
          item.looks.forEach((l) => looks.appendChild(el("i", "", escapeHtml(l.name || l.id))));
          head.appendChild(looks);
        }
        if (hasBody) head.appendChild(el("span", "scene-caret", '<svg class="icon"><use href="#s-icon-script"></use></svg>'));
        head.appendChild(assetToggleBtn(ep.name, item, disabled, reload, "visual"));
        const editBtn = el("button", "pi-act pi-edit", "编辑");
        editBtn.type = "button";
        editBtn.title = "改这条视觉设定的正文（保存写回 视觉设定.md，标题行与总表不动）";
        const delBtn = el("button", "pi-act pi-del", "删除");
        delBtn.type = "button";
        delBtn.title = "从 视觉设定.md 删掉这一条（含正文与总表行）；不影响已生成的提示词条目和图片，不可恢复";
        head.appendChild(editBtn);
        head.appendChild(delBtn);
        row.appendChild(head);
        const bodyEl = el("div", "ai-body file-raw");
        bodyEl.textContent = hasBody ? item.bodyLines.join("\n") : "";
        row.appendChild(bodyEl);
        // caret/详情＝收起正文区；编辑态下点它＝先退出编辑（内容改过则确认丢弃），再收起。
        if (hasBody) head.addEventListener("click", () => {
          const editing = bodyEl.querySelector(".pi-editor");
          if (editing && row.classList.contains("is-expanded")) {
            const ta = editing.querySelector(".pi-textarea");
            if (ta && ta.value.trim() !== item.bodyLines.join("\n").trim()
              && !window.confirm("正在编辑这条设定，收起会丢弃未保存的修改，确定？")) return;
            bodyEl.classList.add("file-raw");
            bodyEl.replaceChildren();
            bodyEl.textContent = item.bodyLines.join("\n");
          }
          row.classList.toggle("is-expanded");
        });

        editBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          if (bodyEl.querySelector(".pi-editor")) return;
          row.classList.add("is-expanded");
          bodyEl.classList.remove("file-raw");
          bodyEl.replaceChildren();
          const ta = document.createElement("textarea");
          ta.className = "pi-textarea";
          ta.rows = Math.min(24, Math.max(6, item.bodyLines.length + 2));
          ta.value = item.bodyLines.join("\n");
          ta.placeholder = "设定正文（一行一条，如「- 身份锚点：…」），保存写回本条目区";
          const bar = el("div", "pi-editor-bar");
          const saveBtn = el("button", "btn-primary pi-save", "保存");
          saveBtn.type = "button";
          const cancelBtn = el("button", "btn-ghost pi-cancel", "取消");
          cancelBtn.type = "button";
          bar.append(saveBtn, cancelBtn);
          const editor = el("div", "pi-editor");
          editor.append(ta, bar);
          bodyEl.appendChild(editor);
          ta.focus();
          const restore = () => {
            bodyEl.classList.add("file-raw");
            bodyEl.replaceChildren();
            bodyEl.textContent = item.bodyLines.join("\n");
            row.classList.remove("is-expanded"); // 取消＝退出编辑并收起（否则露出只读正文，看着像"又弹详情"）
          };
          cancelBtn.addEventListener("click", (event) => { event.stopPropagation(); restore(); });
          saveBtn.addEventListener("click", async () => {
            saveBtn.disabled = true;
            try {
              const fresh = await FS.readText(state.token, `剧集/${ep.name}/视觉设定.md`);
              await FS.writeText(state.token, `剧集/${ep.name}/视觉设定.md`, RENDER.replaceVisualBody(fresh.text, item.id, ta.value));
              toast(`已保存 ${item.id} 的设定正文`);
              loadView(content);
            } catch (error) {
              toast("保存失败：" + (error?.message || error), true);
              saveBtn.disabled = false;
            }
          });
        });

        delBtn.addEventListener("click", async (event) => {
          event.stopPropagation();
          if (!window.confirm(
            `删除视觉条目 ${item.id}？\n将从 视觉设定.md 移除这一整段（含「资产出项总表」对应行）。`
            + "不影响 资产生图提示词.md 已生成的条目和图片。磁盘真删、不可恢复。",
          )) return;
          delBtn.disabled = true;
          try {
            const fresh = await FS.readText(state.token, `剧集/${ep.name}/视觉设定.md`);
            const res = RENDER.filterVisualDisabled(fresh.text, new Set([item.id]));
            if (!res.removed) { toast(`没找到条目 ${item.id}（文件可能已被改动），未删除`); delBtn.disabled = false; return; }
            await FS.writeText(state.token, `剧集/${ep.name}/视觉设定.md`, res.text);
            toast(`已删除视觉条目 ${item.id}`);
            loadView(content);
          } catch (error) {
            toast("删除失败：" + (error?.message || error), true);
            delBtn.disabled = false;
          }
        });
        card.appendChild(row);
      });
      content.appendChild(card);
    });
  }

  /* ===== 资产列表：生图提示词（按 人物/生物/场景/道具 分组，对应四页签的分段） ===== */
  function renderPrompts(content, text, disabled = new Set()) {
    content.replaceChildren();
    const ep = currentEpisode();
    const parsed = RENDER.parseAssetPrompts(text);
    const buckets = new Map(ASSET_TYPES.map((t) => [t.id, []]));
    const others = [];
    parsed.items.forEach((item) => {
      const t = classifyAssetItem(item);
      (t ? buckets.get(t.id) : others).push(item);
    });
    const statBar = el("div", "sp-stats");
    const disabledCount = parsed.items.filter((i) => disabled.has(i.id)).length;
    statBar.innerHTML =
      `<span class="sp-stat"><b>${parsed.items.length}</b>IMG 项</span>` +
      ASSET_TYPES.map((t) => `<span class="sp-stat"><b>${buckets.get(t.id).length}</b>${t.label}</span>`).join("") +
      `<span class="sp-stat${parsed.missingCopy ? " is-warn" : ""}"><b>${parsed.missingCopy}</b>缺可复制正文</span>` +
      (disabledCount ? `<span class="sp-stat is-warn"><b>${disabledCount}</b>已禁用</span>` : "");
    content.appendChild(statBar);

    // 手动模式：常驻「＋ 新增条目」——粘贴第三方 AI 的生图提示词，写回 资产生图提示词.md。
    if (isManualMode()) {
      const addBar = el("div", "pi-addbar");
      const addBtn = el("button", "btn-primary pi-add-entry", "＋ 新增条目");
      addBtn.type = "button";
      addBtn.title = "手动登记一条 IMG 资产与可复制提示词（ID 需 IMG- 开头，按 IMG-CHAR/LOOK/CREA/LOC/PROP 前缀自动归类）";
      // 存完走 refreshViewMissing：既重读查看区，也把 tab 上的「· 缺」标撤掉。
      addBtn.addEventListener("click", () => openPromptAddDialog(ep, () => refreshViewMissing()));
      addBar.appendChild(addBtn);
      addBar.appendChild(el("span", "task-hint", "把第三方工具出的提示词贴进来，资产确认台即可挂图采用；不需要 AI 生成。"));
      content.appendChild(addBar);
    }

    if (!parsed.items.length) {
      if (isManualMode()) {
        content.appendChild(el("div", "file-note", "<strong>还没有条目</strong>点上方「＋ 新增条目」粘贴第三方生图提示词；或到「资产确认台」直接新增卡片并上传图。"));
        return;
      }
      content.appendChild(el("div", "file-note", "<strong>没解析出 IMG- 条目</strong>用上方资产生成卡的「生图提示词」模式，按人物/生物/场景/道具页签分别生成。原文预览："));
      content.appendChild(el("div", "file-raw", escapeHtml(text)));
      return;
    }

    const renderOne = (item, groupHost) => {
      const has = !!item.body;
      const off = disabled.has(item.id);
      const card = el("div", "prompt-item" + (has ? "" : " is-missing") + (off ? " is-disabled" : ""));
      const head = el("div", "pi-head" + (has ? " is-clickable" : ""));
      head.appendChild(el("span", "ai-id", escapeHtml(item.id)));
      head.appendChild(nameCell(item.id.replace(/^IMG-/, ""), item.name, currentEpisode(), "prompts", () => loadView(content)));
      // 行内生成结果缩略（生成成功后填入，点开预览）。
      const thumb = el("span", "pi-thumb");
      thumb.hidden = true;
      head.appendChild(thumb);
      head.appendChild(el("span", "pi-count", has ? item.copyLines + " 行正文" : "缺正文 ⚠"));
      if (has) head.appendChild(el("span", "scene-caret", '<svg class="icon"><use href="#s-icon-script"></use></svg>'));
      head.appendChild(assetToggleBtn(ep.name, item, disabled, () => loadView(content), "prompts"));
      const genBtn = el("button", "pi-act pi-gen", "生成");
      genBtn.type = "button";
      genBtn.title = "用当前出图后端（图片 API / ComfyUI，配置在「资产确认台」顶部）按这条正文生成一张图并采用；结果缩略显示在本行，可点开预览";
      if (!has || off) genBtn.disabled = true;
      if (isManualMode()) genBtn.hidden = true; // 手动模式不在这里出图（图到确认台上传采用）
      const editBtn = el("button", "pi-act pi-edit", "编辑");
      editBtn.type = "button";
      editBtn.title = "改这条的可复制提示词正文（保存写回 资产生图提示词.md，确认台出图即用新正文）";
      const delBtn = el("button", "pi-act pi-del", "删除");
      delBtn.type = "button";
      delBtn.title = "从 资产生图提示词.md 删掉这一条（含正文），并删掉它已生成的图；不可恢复";
      head.appendChild(genBtn);
      head.appendChild(editBtn);
      head.appendChild(delBtn);
      card.appendChild(head);

      const bodyEl = el("div", "pi-body");
      if (has) bodyEl.appendChild(copyBlock(item.bodyZh ? "可复制提示词 · 英文正文（出图用这段）" : "可复制提示词（整段粘出去就能用）", item.bodyEn || item.body, "en"));
      if (item.bodyZh) bodyEl.appendChild(copyBlock("中文对照", item.bodyZh, "zh"));
      else if (!has) bodyEl.appendChild(el("p", "gen-hint", "本条目没解析出 `### 可复制提示词` 正文（应落在《资产生图提示词.md》对应条目下）。"));
      card.appendChild(bodyEl);

      if (has) head.addEventListener("click", (e) => {
        if (e.target.closest(".pi-act")) return; // 行内按钮不触发展开/收起
        card.classList.toggle("is-expanded");
      });

      // 编辑：展开卡片、正文换成 textarea。保存＝重读最新文件→replacePromptCopyBody
      // 只替换该条正文区→writeText→重渲（确认台读的就是这份文件，改完出图即生效）。
      editBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        if (bodyEl.querySelector(".pi-editor")) return;
        card.classList.add("is-expanded");
        bodyEl.replaceChildren();
        const ta = document.createElement("textarea");
        ta.className = "pi-textarea";
        ta.rows = Math.min(24, Math.max(6, (item.body || "").split("\n").length + 2));
        ta.value = item.body || "";
        ta.placeholder = "可复制提示词正文（一行一段，保存时自动按 `> ` 引用行格式写回）";
        const bar = el("div", "pi-editor-bar");
        const saveBtn = el("button", "btn-primary pi-save", "保存");
        saveBtn.type = "button";
        const cancelBtn = el("button", "btn-ghost pi-cancel", "取消");
        cancelBtn.type = "button";
        bar.appendChild(saveBtn);
        bar.appendChild(cancelBtn);
        const editor = el("div", "pi-editor");
        editor.appendChild(ta);
        editor.appendChild(bar);
        bodyEl.appendChild(editor);
        ta.focus();
        cancelBtn.addEventListener("click", () => {
          bodyEl.replaceChildren();
          if (has) {
            bodyEl.appendChild(copyBlock(item.bodyZh ? "可复制提示词 · 英文正文（出图用这段）" : "可复制提示词（整段粘出去就能用）", item.bodyEn || item.body, "en"));
            if (item.bodyZh) bodyEl.appendChild(copyBlock("中文对照", item.bodyZh, "zh"));
          } else bodyEl.appendChild(el("p", "gen-hint", "本条目没解析出 `### 可复制提示词` 正文。"));
          card.classList.remove("is-expanded"); // 取消＝退出编辑并收起（否则露出只读正文，看着像"又弹详情"）
        });
        saveBtn.addEventListener("click", async () => {
          const ep = currentEpisode();
          if (!ep) return;
          const rel = `剧集/${ep.name}/资产生图提示词.md`;
          saveBtn.disabled = true;
          try {
            const fresh = await FS.readText(state.token, rel);
            const next = RENDER.replacePromptCopyBody(fresh.text, item.id, ta.value.trimEnd());
            await FS.writeText(state.token, rel, next);
            toast(`已保存 ${item.id} 的提示词正文`);
            loadView(content); // 重读文件刷新（确认台数据源同一份，自动同步）
          } catch (error) {
            toast("保存失败：" + (error?.message || error), true);
            saveBtn.disabled = false;
          }
        });
      });
      delBtn.addEventListener("click", async (event) => {
        event.stopPropagation(); // head 点开是展开/收起，删除别连带触发
        const ep = currentEpisode();
        if (!ep) return;
        const rel = `剧集/${ep.name}/资产生图提示词.md`;
        let imgN = 0;
        try { imgN = (await listAssetImages(ep.name, item.id)).length; } catch (_) {}
        if (!window.confirm(
          `删除条目 ${item.id}？\n将从 资产生图提示词.md 移除这一整段`
          + (imgN ? `，并删掉它已生成的 ${imgN} 张图` : "")
          + "。磁盘真删、不可恢复。",
        )) return;
        delBtn.disabled = true;
        try {
          // 重读重解析再按行切除：拿最新行号，避免用渲染时的旧 text 误删。
          const fresh = await FS.readText(state.token, rel);
          const found = RENDER.parseAssetPrompts(fresh.text).items.find((i) => i.id === item.id);
          if (found) {
            const kept = fresh.text.replace(/\r\n?/g, "\n").split("\n");
            kept.splice(found.startLine, found.endLine - found.startLine);
            await FS.writeText(state.token, rel, kept.join("\n"));
          }
          const removed = await removeAssetImages(ep.name, item.id);
          toast(`已删除 ${item.id}${removed ? `（含 ${removed} 张图）` : ""}`);
          loadView(content); // 重读文件刷新列表与统计
        } catch (error) {
          toast("删除失败：" + (error?.message || error), true);
          delBtn.disabled = false;
        }
      });
      // 行内生成：复用确认台同一套 generateOne/saveAssetBlob（后端配置在确认台顶部切）。
      // 成功→采用该图→本行缩略显示（点开全屏预览）。异步回显已有采用图。
      const showThumb = (fileName) => {
        FS.readBlob(state.token, `剧集/${ep.name}/${ASSETS_DIR}/${fileName}`)
          .then((f) => {
            thumb.replaceChildren();
            const im = el("img");
            im.src = URL.createObjectURL(f);
            thumb.appendChild(im);
            thumb.hidden = false;
            thumb.title = `${item.id} 已采用 ${fileName}（点开大图）`;
          })
          .catch(() => {});
      };
      thumb.addEventListener("click", (e) => {
        e.stopPropagation();
        const im = thumb.querySelector("img");
        if (im && im.src) openImagePreview(im.src, `${item.id} · ${item.name || ""}`);
      });
      if (has && !off) {
        latestAdopted(ep.name, item.id).then((n) => { if (n) showThumb(n); }); // 回显历史采用图
      }
      genBtn.addEventListener("click", async (event) => {
        event.stopPropagation();
        if (!has) return;
        if (!confirmBackendReady()) {
          toast(confirmBackend === "comfy" ? "ComfyUI 未就绪：到「资产确认台」选工作流或切「图片 API」" : "图片 API 未就绪，先去「设置 · API设置」", true);
          return;
        }
        const oldText = genBtn.textContent;
        genBtn.disabled = true; genBtn.textContent = "生成中…";
        const ctrl = new AbortController();
        card._genAbort = ctrl;
        try {
          const blob = await generateOne(item, { ep, ratioOf: assetRatioOf }, ctrl.signal);
          const name = await saveAssetBlob(ep, item.id, blob, blob.type || "image/png");
          showThumb(name);
          toast(`已生成并采用 ${item.id}`);
        } catch (error) {
          if (error?.name !== "AbortError") toast("生成失败：" + (error?.message || error), true);
        } finally {
          genBtn.disabled = false; genBtn.textContent = oldText;
          card._genAbort = null;
        }
      });
      card.dataset.imgId = item.id; // 供确认台「编辑」跨 tab 定位并展开
      groupHost.appendChild(card);
    };

    const groups = ASSET_TYPES.map((t) => ({ label: t.label, heading: t.heading, list: buckets.get(t.id) }));
    if (others.length) groups.push({ label: "未分类", heading: "", list: others });
    groups.forEach((group) => {
      const block = el("div", "prompt-group");
      const head = el("div", "prompt-group-head");
      head.appendChild(el("strong", null, escapeHtml(group.heading || group.label)));
      head.appendChild(el("span", "pg-count", group.list.length + " 条"));
      block.appendChild(head);
      const groupHost = el("div", "prompt-group-body");
      if (!group.list.length) {
        groupHost.appendChild(el("p", "ag-empty", group.heading
          ? `本类还没有条目——用资产生成卡「生图提示词」模式的「${group.label}」页签生成后保存。`
          : "ID 前缀认不出类型的条目（建议 IMG-CHAR/LOOK/CREA/LOC/PROP-…），仍会正常出图。"));
      }
      group.list.forEach((item) => renderOne(item, groupHost));
      block.appendChild(groupHost);
      content.appendChild(block);
    });
  }

  // 手动模式「＋ 新增条目」弹框：填 ID/名/类型 + 贴第三方提示词正文，写回 资产生图提示词.md。
  // ID 归一化：大写、缺 IMG- 前缀自动补；类型下拉只作归类提示，最终以 ID 前缀为准（classifyAssetItem 同口径）。
  function openPromptAddDialog(ep, reload) {
    document.querySelectorAll(".confirm-manu-modal").forEach((m) => m.remove());
    const overlay = el("div", "confirm-manu-modal");
    const box = el("div", "confirm-manu-box np-modal");
    box.innerHTML = "<strong style='display:block;margin:0 0 14px;font-size:15px;'>新增生图提示词条目</strong>";
    const field = (label) => {
      const row = el("div", "confirm-manu-row");
      row.appendChild(el("label", "confirm-manu-label", label));
      const inp = el("input", "confirm-manu-input");
      inp.type = "text"; inp.autocomplete = "off";
      row.appendChild(inp);
      box.appendChild(row);
      return inp;
    };
    const idInp = field("ID（必填，IMG- 开头，例：IMG-CHAR-001）");
    const nameInp = field("名称（可选）");
    const typeRow = el("div", "confirm-manu-row");
    typeRow.appendChild(el("label", "confirm-manu-label", "类型（按 ID 前缀自动认，认不出按这里归段）"));
    const typeCombo = comboSelect([
      { value: "auto", label: "（自动按 ID 前缀）" },
      ...ASSET_TYPES.map((t) => ({ value: t.id, label: t.label })),
    ]);
    typeCombo.value = "auto";
    typeCombo.el.classList.add("confirm-manu-tag");
    typeRow.appendChild(typeCombo.el);
    box.appendChild(typeRow);
    const taRow = el("div", "confirm-manu-row confirm-manu-tarow");
    taRow.appendChild(el("label", "confirm-manu-label", "可复制提示词正文（整段粘进来；中英对照＝英文段空一行中文段，出图喂英文段）"));
    const ta = document.createElement("textarea");
    ta.className = "confirm-manu-textarea";
    ta.rows = 7;
    ta.placeholder = "例：A young woman with long black hair, wearing a red hanfu, full body, front view, white background…";
    taRow.appendChild(ta);
    box.appendChild(taRow);
    const actionsRow = el("div", "confirm-manu-actions");
    const saveBtn = el("button", "btn-primary confirm-manu-save", "保存");
    saveBtn.type = "button";
    const cancelBtn = el("button", "btn-ghost confirm-manu-cancel", "取消");
    cancelBtn.type = "button";
    actionsRow.append(saveBtn, cancelBtn);
    box.appendChild(actionsRow);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    idInp.focus();
    const close = () => {
      overlay.remove();
      document.removeEventListener("keydown", onKey);
    };
    const onKey = (e) => { if (e.key === "Escape" && !openCombo) close(); };
    overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
    document.addEventListener("keydown", onKey);
    cancelBtn.addEventListener("click", close);
    saveBtn.addEventListener("click", async () => {
      let id = idInp.value.trim().toUpperCase().replace(/[^A-Z0-9\-_/]/g, "");
      if (!id) { toast("ID 不能为空", true); idInp.focus(); return; }
      if (!id.startsWith("IMG-")) id = "IMG-" + id;
      const body = ta.value.trim();
      const typeId = typeCombo.value === "auto"
        ? (ASSET_TYPES.find((t) => t.idRe.test(id)) || {}).id
        : typeCombo.value;
      const heading = (ASSET_TYPES.find((t) => t.id === typeId) || {}).heading || "未分类";
      saveBtn.disabled = true;
      try {
        const rel = `剧集/${ep.name}/资产生图提示词.md`;
        let cur = "";
        try { cur = (await FS.readText(state.token, rel)).text; } catch (error) {
          if (error?.name !== "NotFoundError") throw error;
          cur = "# 手动生图提示词\n\n> 由 02「生图提示词 · ＋ 新增条目」维护：`# 类型类` 分段，条目 `## IMG-ID · 名` ＋ `### 可复制提示词` 引用正文。\n";
        }
        if (RENDER.parseAssetPrompts(cur).items.some((i) => i.id === id)) {
          toast(`条目 ${id} 已存在，直接编辑那条或换个 ID`, true);
          saveBtn.disabled = false;
          return;
        }
        const next = RENDER.appendPromptItem(cur, { id, name: nameInp.value.trim().slice(0, 100), heading, body });
        await FS.writeText(state.token, rel, next);
        await rescanEpisodeFiles(ep.name);
        toast(`已新增 ${id}`);
        close();
        reload();
      } catch (error) {
        toast("保存失败：" + (error?.message || error), true);
        saveBtn.disabled = false;
      }
    });
  }

  /* ===== 资产确认台：出图 + 采用（数据源=资产生图提示词.md 的 IMG 条目） ===== */
  // 出图走 __MS_STORY_IMG__（画布同款图片 API + grsai 提交→轮询 + CORS 回退 proxy），
  // 结果 Blob 经 FS.writeBinary 落进 剧集/<EP>/assets/；同 ID 重生成加序号不覆盖（保留历史）。
  const ASSETS_DIR = "assets"; // 相对本集目录，存生成/上传的图片
  let confirmAbort = null; // 批量生成的中止器（顶部「停止」触发）

  // ComfyUI 批量并发上限：同时提交给几台机器（真实并发= min(该值, 任务池机器数)）。
  // 图片 API 后端不受影响（中转限流/计费，保持串行）。出图/出片共用一个值。
  const COMFY_CONC_KEY = "manshiguang:story:comfy-concurrency";
  let comfyConcurrency = 2;
  try { const c = parseInt(localStorage.getItem(COMFY_CONC_KEY) || "", 10); if (Number.isFinite(c) && c >= 1 && c <= 8) comfyConcurrency = c; } catch (_) {}
  function persistComfyConcurrency() { try { localStorage.setItem(COMFY_CONC_KEY, String(comfyConcurrency)); } catch (_) {} }
  // 池机器数现读（comfy-pool.js 在 story 页加载；漏挂退 1=旧串行行为）
  function comfyPoolSize() {
    try { return window.__MS_COMFY_POOL__ ? window.__MS_COMFY_POOL__.poolSize() : 1; } catch (_) { return 1; }
  }

  // 出图后端：api=画布图片 API（grsai/云雾），comfy=画布 ComfyUI（工作流出图）。选择沿用一次。
  const CONFIRM_BACKEND_KEY = "manshiguang:story:confirm-backend";
  let confirmBackend = "api";
  try { const b = localStorage.getItem(CONFIRM_BACKEND_KEY); if (b === "comfy" || b === "api") confirmBackend = b; } catch (_) {}
  function persistConfirmBackend() {
    try { localStorage.setItem(CONFIRM_BACKEND_KEY, confirmBackend); } catch (_) {}
  }
  // ComfyUI 后端选的工作流（相对 workflows/ 的路径）。
  const CONFIRM_COMFY_WF_KEY = "manshiguang:story:confirm-comfy-workflow";
  let confirmComfyWorkflow = "";
  try { confirmComfyWorkflow = localStorage.getItem(CONFIRM_COMFY_WF_KEY) || ""; } catch (_) {}
  function persistConfirmComfyWorkflow(p) {
    confirmComfyWorkflow = p;
    try { localStorage.setItem(CONFIRM_COMFY_WF_KEY, p); } catch (_) {}
  }

  // 图片 API 后端选的中转（profile.id）+ 模型（该中转内的模型名）。只影响确认台，不写回画布。
  const CONFIRM_API_KEY = "manshiguang:story:confirm-api"; // { transitId, model }
  let confirmApiTransit = "";
  let confirmApiModel = "";
  try {
    const saved = JSON.parse(localStorage.getItem(CONFIRM_API_KEY) || "{}");
    confirmApiTransit = String(saved.transitId || "");
    confirmApiModel = String(saved.model || "");
  } catch (_) {}
  function persistConfirmApi() {
    try { localStorage.setItem(CONFIRM_API_KEY, JSON.stringify({ transitId: confirmApiTransit, model: confirmApiModel })); } catch (_) {}
  }

  // 02 图片 API 参数覆写（对齐画布图片节点）：ratio=""=跟随视图档比例；size=画质档。
  const CONFIRM_IMAGE_PARAMS_KEY = "manshiguang:story:confirm-image-params";
  let confirmImageRatio = "";
  let confirmImageSize = "2K";
  try {
    const saved = JSON.parse(localStorage.getItem(CONFIRM_IMAGE_PARAMS_KEY) || "{}");
    confirmImageRatio = String(saved.ratio || "");
    confirmImageSize = ["1K", "2K", "4K"].includes(saved.size) ? saved.size : "2K";
  } catch (_) {}
  function persistConfirmImageParams() {
    try { localStorage.setItem(CONFIRM_IMAGE_PARAMS_KEY, JSON.stringify({ ratio: confirmImageRatio, size: confirmImageSize })); } catch (_) {}
  }

  // ComfyUI 工作流参数覆写：{ [workflowPath]: { [nodeId]: { key: value } } }，两链路各存各的。
  const WF_IMAGE_PARAMS_KEY = "manshiguang:story:confirm-comfy-params";
  const WF_VIDEO_PARAMS_KEY = "manshiguang:story:video-comfy-params";
  function readWfParams(key) {
    try { const o = JSON.parse(localStorage.getItem(key) || "{}"); return o && typeof o === "object" ? o : {}; } catch (_) { return {}; }
  }
  function persistWfParams(key, store) {
    try { localStorage.setItem(key, JSON.stringify(store)); } catch (_) {}
  }
  let wfParamsImage = readWfParams(WF_IMAGE_PARAMS_KEY);
  let wfParamsVideo = readWfParams(WF_VIDEO_PARAMS_KEY);

  // 每分镜秒数覆写（出片卡上可改）：{ [unitId]: 秒 }，空/缺省＝回落分镜「时长」→再回落面板秒数。
  const UNIT_DUR_KEY = "manshiguang:story:video-unit-duration";
  let unitDurOverride = readWfParams(UNIT_DUR_KEY);
  const persistUnitDur = () => persistWfParams(UNIT_DUR_KEY, unitDurOverride);

  // 分组开关（照画布 comfyOffGroups）：{ [workflowPath]: [关闭的组标题] }，两链路各存各的。
  // 「以连线为准」（画布 comfyCanvasAuthoritative）：每面板一个标量，默认开（"0"＝关）。
  const WF_IMAGE_OFF_KEY = "manshiguang:story:confirm-comfy-offgroups";
  const WF_VIDEO_OFF_KEY = "manshiguang:story:video-comfy-offgroups";
  const CONFIRM_AUTH_KEY = "manshiguang:story:confirm-comfy-authoritative";
  const VIDEO_AUTH_KEY = "manshiguang:story:video-comfy-authoritative";
  let wfOffImage = readWfParams(WF_IMAGE_OFF_KEY);
  let wfOffVideo = readWfParams(WF_VIDEO_OFF_KEY);
  let confirmComfyAuth = true;
  let videoComfyAuth = true;
  try { confirmComfyAuth = localStorage.getItem(CONFIRM_AUTH_KEY) !== "0"; } catch (_) {}
  try { videoComfyAuth = localStorage.getItem(VIDEO_AUTH_KEY) !== "0"; } catch (_) {}
  function persistComfyAuth(key, on) { try { localStorage.setItem(key, on ? "1" : "0"); } catch (_) {} }

  // ComfyUI 生成物「存后删除输出目录原件」：项目 assets 已存一份，不再留双份（删除不可还原）。
  // 02/03 都＝逐卡勾选（卡面「存后删」，全局键只作新卡默认值）。清理失败静默不拦生成——宁留双份不误伤。
  const CONFIRM_TAKEOVER_KEY = "manshiguang:story:confirm-comfy-takeover";
  const VIDEO_TAKEOVER_KEY = "manshiguang:story:video-comfy-takeover";
  let comfyTakeoverImage = true;
  let comfyTakeoverVideo = true;
  try { comfyTakeoverImage = localStorage.getItem(CONFIRM_TAKEOVER_KEY) !== "0"; } catch (_) {}
  try { comfyTakeoverVideo = localStorage.getItem(VIDEO_TAKEOVER_KEY) !== "0"; } catch (_) {}
  // 02 逐卡「存后删除原文件」覆写（资产卡上勾）：{ [imgId]: 0|1 }，缺省＝跟随全局默认（开）。
  const IMG_TAKEOVER_KEY = "manshiguang:story:confirm-unit-takeover";
  let imgTakeover = readWfParams(IMG_TAKEOVER_KEY);
  const persistImgTakeover = () => persistWfParams(IMG_TAKEOVER_KEY, imgTakeover);
  const takeoverOnForImage = (imgId) => imgTakeover[imgId] ?? comfyTakeoverImage;
  // 03 逐镜「存后删除原文件」覆写（出片卡上勾）：{ [unitId]: 0|1 }，缺省＝跟随全局默认（开）。
  const UNIT_TAKEOVER_KEY = "manshiguang:story:video-unit-takeover";
  let unitTakeover = readWfParams(UNIT_TAKEOVER_KEY);
  const persistUnitTakeover = () => persistWfParams(UNIT_TAKEOVER_KEY, unitTakeover);
  const takeoverOnFor = (unitId) => unitTakeover[unitId] ?? comfyTakeoverVideo;
  // 收尾兜底动作，图/片都已采用落盘：任何未删/失败一律静默（宁留双份不误伤），绝不弹红条打扰结果。
  function takeOverComfySource(src) {
    if (!src || !src.name) return;
    fetch("/__comfy_cleanup/", {
      method: "POST", headers: { "Content-Type": "application/json" }, mode: "same-origin",
      body: JSON.stringify({ base: src.base, files: [src] }),
    }).catch(() => {});
  }

  /* ---- 工作流虚拟模板接确认台（canvas/wf-templates.js，data/wf-templates.json，templates 页维护）----
     选择变量存 token（`tpl:<id>@<n>`＝模板模式，裸 path＝原始工作流）；
     wfSelPath(token)＝解析后真实 path，store/offStore/pins/提交一律按它分桶（同 motion/workshop 口径）。 */
  const WF_TPL = () => window.__MS_WF_TPL__;
  let storyWfTpls = [];
  async function ensureStoryWfTpls() {
    const T = WF_TPL(); if (!T) return;
    try { storyWfTpls = await T.load(); } catch (_) {}
  }
  function resolveWfSel(sel) {
    const SEL = window.__MS_WF_SELECT__;
    if (SEL) return SEL.resolveSelection(sel, storyWfTpls); // tpl 命中→真实 path；已删→path 空串（调用方回落）；裸 path 原样
    const T = WF_TPL();
    const raw = String(sel || "");
    if (!T || !raw.startsWith("tpl:")) return { hit: null, path: raw }; // 公共层没载上＝旧保底口径
    const hit = T.resolve(storyWfTpls, raw);
    return hit ? { hit, path: hit.path } : { hit: null, path: "" };
  }
  const wfSelPath = (sel) => resolveWfSel(sel).path;
  const wfSelHit = (sel) => resolveWfSel(sel).hit;
  const wfTplSeedOff = (mode, groups, seed) => (WF_TPL() ? WF_TPL().seedOff(mode, groups, seed) : (Array.isArray(seed) ? seed.slice() : []));
  const wfTplVisibleGroups = (mode, groups) => (WF_TPL() ? WF_TPL().visibleGroups(mode, groups) : groups);
  const wfTplEffectiveOff = (mode, groups, seed, userOff) => (WF_TPL() ? WF_TPL().effectiveOff(mode, groups, seed, userOff) : (Array.isArray(userOff) ? userOff : []));
  // 切到模板项＝重播种分组（删记录让 resolveOffGroups 带 hit 重播）+ auth 默认（模板设了才覆盖）
  function applyTplOnSelChange(sel, offStore, offKey, authSet) {
    const hit = wfSelHit(sel);
    if (!hit) return;
    const path = hit.path;
    if (path) { delete offStore[path]; persistWfParams(offKey, offStore); }
    const a = WF_TPL() ? WF_TPL().authDef(hit.mode) : null;
    if (a != null) authSet(a);
  }
  // 出图/出片下拉选项：过滤/补显逻辑唯一在公共层 canvas/wf-select.js（kind 匹配模板置顶组，再接原始工作流；
  // saved 跨 kind 补到队头，防 comboSelect.setOptions 静默回落挤掉选择）。
  function wfSelOptions(kind, list, saved) {
    const SEL = window.__MS_WF_SELECT__;
    if (SEL) return SEL.buildItems({ kind, templates: storyWfTpls, raws: list, saved, savedFirst: true });
    const T = WF_TPL(); // 公共层没载上＝旧保底口径
    const out = [];
    const norm = (k2) => (["image", "text", "audio"].includes(k2) ? k2 : "video");
    if (T) for (const t of (storyWfTpls || [])) {
      if (norm(t.kind) !== kind) continue;
      (t.modes || []).forEach((m, i) => out.push({ value: T.token(t.id, i), label: `${t.name} · ${m.label || ("模式" + (i + 1))}`, title: m.path, group: "工作流模板" }));
    }
    for (const w of list) out.push({ value: w.path, label: w.name, group: "原始工作流" });
    if (saved && String(saved).startsWith("tpl:") && !out.some((o) => o.value === saved)) {
      const hit = T && T.resolve(storyWfTpls, saved);
      if (hit) out.unshift({ value: saved, label: `${hit.tpl.name} · ${hit.mode.label || ("模式" + (hit.modeIdx + 1))}`, title: hit.path, group: "工作流模板" });
    }
    return out;
  }
  // 提交链统一入口：模板命中＝白名单 def 垫底、本页覆写覆盖（用户没动的项也吃模板默认值）。
  function wfSubmitEdits(sel, pageEdits) {
    const hit = wfSelHit(sel);
    const T = WF_TPL();
    return hit && T ? T.mergeEdits(hit.mode, pageEdits) : { ...(pageEdits || {}) };
  }

  // 取某工作流的关闭分组清单（生成/面板统一口径）：没记过先播种，存下后用户开关跨刷新保留。
  // 带分组的工作流若用空 offGroups convert 会把旁路组错误救活，故必须先播种。
  // hit（模板模式）＝活口径：白名单组听本页记录（未记过的按模板 def 播种），未勾进白名单的组自动回落文件旁路态。
  async function resolveOffGroups(path, offStore, offKey, hit) {
    if (!path) return [];
    let g = null;
    const groupsOf = async () => {
      if (!g) {
        try { g = await IMG.comfyWorkflowGroups(path); }
        catch (e) { throw new Error(`读取工作流分组失败，无法安全生成：${e.message || e}`); }
      }
      return g;
    };
    if (!Array.isArray(offStore[path])) {
      const gg = await groupsOf();
      offStore[path] = hit ? wfTplSeedOff(hit.mode, gg.groups || [], gg.seed) : gg.seed;
      persistWfParams(offKey, offStore);
    }
    if (hit) {
      const gg = await groupsOf();
      return wfTplEffectiveOff(hit.mode, gg.groups || [], gg.seed, offStore[path]);
    }
    return offStore[path];
  }

  /* ---- 参数面板共用件（照搬画布 video-inspector 的分段按钮 + comfy-node 的按节点覆写） ---- */
  function segmentInto(row, label, opts, getVal, setVal) {
    row.appendChild(el("span", "task-label", label));
    const btns = opts.map(([value, text, title]) => {
      const b = el("button", "btn-ghost confirm-back" + (String(getVal()) === String(value) ? " is-active" : ""), text);
      b.type = "button";
      if (title) b.title = title;
      b.addEventListener("click", () => {
        if (String(getVal()) === String(value)) return;
        setVal(value);
        btns.forEach((x) => x.classList.remove("is-active"));
        b.classList.add("is-active");
      });
      row.appendChild(b);
      return b;
    });
  }

  // ComfyUI 工作流参数（照 03 弹层化）：「工作流参数…」钮开 #wfModal，面板渲染进 #wfBody。
  // 常用参数（☆置顶、◀▶排序）+「全部参数」折叠区；改动按 nodeId:key 记进该工作流覆写表，提交时经 applyEdits 注入。
  // 置顶清单另存 { [wfPath]: [fieldId...] }（paramsKey+":pins"），与覆写值分开。
  // cfg={offStore, offKey, authGet, authSet, tplHit, setToken}：分组开关表 + 「以连线为准」读写器 + 白名单命中 + 模式切换回写。
  function comfyParamsRow(api, store, paramsKey, getPath, cfg) {
    const btn = el("button", "btn-ghost btn-mini", "工作流参数…");
    btn.type = "button";
    btn.title = "分组开关 / 常用参数置顶 / 参数覆写 / 批量并发";
    const ownsModal = () => wfModal && !wfModal.hidden && wfModalOwner === "img";
    const paintBody = (node) => { if (ownsModal()) wfBody.replaceChildren(node); };
    // 批量并发：一行分段按钮（1..4），上限再被任务池机器数夹住。
    // 出图/出片两条链路共用同一 comfyConcurrency；任一处改动即时同步另一处。
    function concRow() {
      const row = el("div", "wf-conc-row");
      const lbl = el("span", "task-label", "批量并发");
      lbl.title = "ComfyUI 批量生成同时提交给几台机器（自动分配挑任务池里最闲的）。实际并发 = min(这里, 任务池机器数)；1＝逐台串行。只影响 ComfyUI 后端，图片/视频 API 保持串行。";
      row.appendChild(lbl);
      for (const n of [1, 2, 3, 4]) {
        const b = el("button", "btn-ghost confirm-back wf-conc" + (comfyConcurrency === n ? " is-active" : ""), String(n));
        b.type = "button";
        b.addEventListener("click", () => {
          comfyConcurrency = n;
          persistComfyConcurrency();
          document.querySelectorAll(".wf-conc").forEach((x) => x.classList.toggle("is-active", x.textContent === String(n)));
          paint();
        });
        row.appendChild(b);
      }
      const pool = comfyPoolSize();
      row.appendChild(el("span", "task-hint", pool > 1 ? `（池内 ${pool} 台可用）` : "（任务池只有 1 台，先在「ComfyUI 设置」把机器勾进池才能并行）"));
      return row;
    }
    // 模板行（03 同款）：模板名＋模式下拉＋编辑本模板；切模式经 cfg.setToken 回写批量栏选择。
    function tplRow() {
      const hit = cfg.tplHit ? cfg.tplHit() : null;
      if (!hit || !cfg.setToken) return null;
      const trow = el("div", "wf-tpl-row");
      trow.appendChild(el("span", "hint", `模板「${hit.tpl.name}」`));
      const mSel = el("select", "wp-input");
      hit.tpl.modes.forEach((m, i) => {
        const o = document.createElement("option");
        o.value = String(i);
        o.textContent = m.label || `模式${i + 1}`;
        mSel.appendChild(o);
      });
      mSel.value = String(hit.modeIdx);
      mSel.addEventListener("change", () => cfg.setToken(`tpl:${hit.tpl.id}@${mSel.value}`));
      trow.appendChild(mSel);
      const editBtn = el("button", "btn-ghost btn-mini", "编辑本模板");
      editBtn.type = "button";
      editBtn.title = "打开工作流模板配置页（白名单/模式）";
      editBtn.addEventListener("click", () => {
        window.open(`../templates/index.html?tpl=${encodeURIComponent(hit.tpl.id)}&wf=${encodeURIComponent(hit.path || getPath())}`, "_blank");
      });
      trow.appendChild(editBtn);
      return trow;
    }
    let loadedPath = "";
    let loadedOffSig = "";
    let fields = [];
    let groups = [];
    let curOff = [];
    let tplMissing = []; // 白名单里当前不可见的项（组关/工作流改了），note 提示
    let loadErr = ""; // 读分组/读参数失败：弹层内回显（批量栏注记在遮罩后看不见）
    let pinsOpen = false; // 常用参数区折叠态（默认收起，置顶时自动展开）
    const PINS = () => paramsKey + ":pins";
    const readPins = () => {
      try { const o = JSON.parse(localStorage.getItem(PINS()) || "{}"); return o && typeof o === "object" ? o : {}; } catch (_) { return {}; }
    };
    const writePins = (map) => { try { localStorage.setItem(PINS(), JSON.stringify(map)); } catch (_) {} };
    const pins = () => {
      const list = readPins()[getPath()] || [];
      return Array.isArray(list) ? list.filter((id) => fields.some((f) => f.id === id)) : [];
    };
    const setPins = (ids) => { const map = readPins(); map[getPath()] = ids; writePins(map); paint(); };
    const cur = () => (store[getPath()] = store[getPath()] || {});
    const setVal = (f, v) => {
      cur()[f.nodeId] = cur()[f.nodeId] || {};
      if (v === "" || v == null) delete cur()[f.nodeId][f.key];
      else cur()[f.nodeId][f.key] = v;
      persistWfParams(paramsKey, store); // 不重绘：控件已是新值；重绘会丢焦点与滚动位置（03 同款）
    };
    const savedVal = (f) => (cur()[f.nodeId] && f.key in cur()[f.nodeId] ? cur()[f.nodeId][f.key] : f.value);
    btn.addEventListener("click", async () => {
      wfModal.hidden = false;
      wfModalOwner = "img";
      wfModalCtl = {
        clear() {
          delete store[getPath()];
          persistWfParams(paramsKey, store);
          paint();
          toast("已清除本工作流参数覆写");
        },
      };
      await render();
      paint();
    });

    function control(f) {
      const box = el("div", "wp-param");
      if (f.kind === "combo" && f.options) {
        const sel = el("select", "wp-input");
        f.options.forEach((o) => { const op = el("option"); op.value = String(o); op.textContent = String(o); sel.appendChild(op); });
        sel.value = String(savedVal(f));
        sel.addEventListener("change", () => setVal(f, sel.value));
        box.appendChild(sel);
      } else if (f.kind === "range") {
        const rng = el("input", "wp-rng"); rng.type = "range";
        if (f.min != null) rng.min = String(f.min);
        if (f.max != null) rng.max = String(f.max);
        if (f.step != null) rng.step = String(f.step);
        const num = el("input", "wp-input wp-num"); num.type = "number"; num.step = "any";
        if (f.min != null) num.min = String(f.min);
        if (f.max != null) num.max = String(f.max);
        rng.value = String(savedVal(f)); num.value = String(savedVal(f));
        rng.addEventListener("input", () => { num.value = rng.value; });
        rng.addEventListener("change", () => setVal(f, Number(rng.value)));
        num.addEventListener("change", () => setVal(f, num.value === "" ? "" : Number(num.value)));
        box.append(rng, num);
      } else if (f.kind === "bool") {
        const chk = el("input", "wp-check"); chk.type = "checkbox"; chk.checked = !!savedVal(f);
        chk.addEventListener("change", () => setVal(f, chk.checked));
        box.appendChild(chk);
      } else if (f.kind === "text") {
        const inp = el("input", "wp-input"); inp.type = "text"; inp.value = String(savedVal(f) ?? "");
        inp.addEventListener("change", () => setVal(f, inp.value === "" ? "" : inp.value));
        box.appendChild(inp);
      } else {
        const num = el("input", "wp-input"); num.type = "number"; num.step = "any";
        num.value = String(savedVal(f));
        num.addEventListener("change", () => setVal(f, num.value === "" ? "" : Number(num.value)));
        box.appendChild(num);
        if (f.seed) {
          const rnd = el("button", "btn-ghost confirm-back wp-rand", "随机");
          rnd.type = "button";
          rnd.addEventListener("click", () => setVal(f, Math.floor(Math.random() * 2 ** 31)));
          box.appendChild(rnd);
        }
      }
      return box;
    }

    function pinBtn(f, isPinned) {
      const b = el("button", "wp-pin" + (isPinned ? " is-on" : ""),
        '<span aria-hidden="true">' + (isPinned ? "★" : "☆") + "</span><span>" + (isPinned ? "已常用" : "设为常用") + "</span>");
      b.type = "button";
      b.title = isPinned ? "从常用参数移除" : "置顶到常用参数";
      b.addEventListener("click", () => {
        const ids = pins();
        const i = ids.indexOf(f.id);
        if (i >= 0) ids.splice(i, 1); else { ids.push(f.id); pinsOpen = true; } // 新置顶自动展开常用区
        setPins(ids);
      });
      return b;
    }

    function moveBtns(f, index, count) {
      const mk = (text, delta, dis) => {
        const b = el("button", "wp-move", text);
        b.type = "button"; b.disabled = dis; b.title = delta < 0 ? "前移" : "后移";
        b.addEventListener("click", () => {
          const ids = pins();
          const i = ids.indexOf(f.id), j = i + delta;
          if (i < 0 || j < 0 || j >= ids.length) return;
          ids.splice(j, 0, ids.splice(i, 1)[0]);
          setPins(ids);
        });
        return b;
      };
      return [mk("◀", -1, index <= 0), mk("▶", 1, index >= count - 1)];
    }

    function cellWrap(f, extra, pinned) {
      // 画布同款两行格：上行＝标签 +（◀▶）+ ☆，下行＝控件本体
      const cell = el("div", "wp-cell");
      const cap = el("div", "wp-cap");
      cap.appendChild(el("span", "wp-label", escapeHtml(f.label)));
      cap.appendChild(el("span", "wp-cap-act"));
      if (extra) extra.forEach((b) => cap.querySelector(".wp-cap-act").appendChild(b));
      cap.querySelector(".wp-cap-act").appendChild(pinBtn(f, pinned));
      cell.append(cap, control(f));
      return cell;
    }

    // 分组开关行（照画布 buildGroupSwitches）：每组一个「启用/关闭」胶囊，关掉即该组节点本次不生成。
    // 组名来自工作流文件＝不可信，一律用 textContent（绝不用 el() 的 innerHTML）。
    function groupRow() {
      const hitG = cfg.tplHit ? cfg.tplHit() : null;
      const vis = hitG ? wfTplVisibleGroups(hitG.mode, groups) : groups;
      if (!vis.length) return null;
      const row = el("div", "wp-groups");
      row.appendChild(el("span", "task-label", hitG && groups.some((g) => !vis.includes(g))
        ? "分组开关（模板白名单只显示勾选项；未显示的组按工作流文件原样）"
        : "分组开关（关掉的组不参与生成）"));
      const pills = el("div", "wp-group-pills"); // 按钮另起一行（画布同款），长组名换行不顶歪标题
      vis.forEach((name) => {
        const on = !curOff.includes(name);
        const b = el("button", "btn-ghost confirm-back wp-group" + (on ? " is-active" : ""));
        b.type = "button";
        b.textContent = (on ? "启用 " : "关闭 ") + name; // textContent，不 innerHTML
        b.title = on ? "点击关闭该分组（组内节点本次生成不执行）" : "点击重新启用该分组";
        b.addEventListener("click", () => {
          const path = getPath();
          const arr = (cfg.offStore[path] = Array.isArray(cfg.offStore[path]) ? cfg.offStore[path].slice() : []);
          const i = arr.indexOf(name);
          if (i >= 0) arr.splice(i, 1); else arr.push(name);
          persistWfParams(cfg.offKey, cfg.offStore);
          render(); // 字段集随开关变化，重取（带新 offGroups）
        });
        pills.appendChild(b);
      });
      // 「重置」＝删本流开关记录、回到文件原生旁路态（重播种）。
      const rst = el("button", "btn-ghost confirm-back wp-group-reset", "重置");
      rst.type = "button"; rst.title = hitG ? "恢复模板默认 + 工作流文件自带态" : "恢复该工作流文件自带的分组启用/旁路状态";
      rst.addEventListener("click", () => {
        const path = getPath();
        delete cfg.offStore[path];
        persistWfParams(cfg.offKey, cfg.offStore);
        render();
      });
      pills.appendChild(rst); // 重置跟分组按钮同一行
      row.appendChild(pills);
      return row;
    }

    // 「以连线为准」勾选（画布 comfyCanvasAuthoritative）：开＝清掉工作流自带多余图片节点与烧死文本模板，只认本次传入；关＝完全按工作流原样。
    // 配了才显示：模板命中且未收进 auth＝不显（生成沿用本页现值）；裸工作流照旧。
    function authRow() {
      const hitA = cfg.tplHit ? cfg.tplHit() : null;
      if (hitA && !(WF_TPL() && WF_TPL().authDef(hitA.mode) != null)) return null;
      const row = el("label", "wp-auth");
      const chk = el("input", "wp-check"); chk.type = "checkbox"; chk.checked = !!cfg.authGet();
      chk.addEventListener("change", () => cfg.authSet(chk.checked));
      const txt = el("span", "task-label", "以传入素材为准");
      const hint = el("span", "task-hint", "清理工作流自带媒体/文本模板");
      row.append(chk, txt, hint);
      row.title = "开：清掉工作流自带的多余图片节点与烧死的文本模板，只认本次实际传入的参考图/提示词。关：完全按工作流原样生成。";
      return row;
    }

    function paint() {
      if (!ownsModal()) return; // 弹层没开（或已归 03）＝不抢 #wfBody
      const sheet = el("div", "wf-sheet");
      if (!getPath()) { paintBody(el("span", "hint", "先选工作流。")); return; }
      const tr = tplRow();
      if (tr) sheet.appendChild(tr);
      sheet.appendChild(concRow());
      // 顺序照 03：模板行 / 并发 / 分组开关 / 以连线为准 / 计数 / 常用 / 全部。
      const grow = groupRow();
      if (grow) sheet.appendChild(grow);
      const arow = authRow();
      if (arow) sheet.appendChild(arow);
      const hit0 = cfg.tplHit ? cfg.tplHit() : null;
      if (!fields.length) {
        sheet.appendChild(el("span", "hint", loadErr || (hit0 ? "模板参数白名单未选项：面板不露参数，生成按工作流原值（去模板页 ☆ 收进要改的项）" : (curOff.length ? `已关 ${curOff.length} 组` : "该工作流没有可覆写的参数"))));
        paintBody(sheet);
        return;
      }
      sheet.appendChild(el("div", "wf-params-note", `共 ${fields.length} 项（清空即${hit0 ? "模板默认" : "工作流原值"}）`
        + (curOff.length ? `，已关 ${curOff.length} 组` : "")
        + (tplMissing.length ? `；白名单 ${tplMissing.length} 项当前不可见` : "")));
      const ids = pins();
      const pinned = ids.map((id) => fields.find((f) => f.id === id)).filter(Boolean);
      if (pinned.length) {
        const dg = el("details", "wp-pins");
        dg.appendChild(el("summary", null, `常用参数（${pinned.length}）`));
        const row = el("div", "wp-row wp-row--pins");
        pinned.forEach((f, i) => row.appendChild(cellWrap(f, moveBtns(f, i, pinned.length), true)));
        dg.appendChild(row);
        if (pinsOpen) dg.open = true;
        dg.addEventListener("toggle", () => { pinsOpen = dg.open; });
        sheet.appendChild(dg);
      } else {
        sheet.appendChild(el("div", "hint", "在「全部参数」点 ☆，把常用参数置顶到这里。"));
      }
      const det = el("details", "wp-all");
      det.appendChild(el("summary", null, `全部参数（${fields.length}）`));
      const body = el("div", "wp-row");
      fields.forEach((f) => body.appendChild(cellWrap(f, null, ids.includes(f.id))));
      det.append(body);
      det.open = true; // 弹层里全部参数默认展开（03 同款）
      sheet.appendChild(det);
      paintBody(sheet);
    }

    async function render() {
      const path = getPath();
      if (!path) { fields = []; groups = []; curOff = []; loadErr = ""; return; }
      let off;
      try { off = await resolveOffGroups(path, cfg.offStore, cfg.offKey, cfg.tplHit ? cfg.tplHit() : null); }
      catch (error) { fields = []; groups = []; loadErr = "读分组失败：" + (error?.message || error); paint(); return; }
      curOff = off;
      const offSig = JSON.stringify(off);
      const pathChanged = loadedPath !== path;
      if (pathChanged || loadedOffSig !== offSig) {
        try {
          const [fs, gm] = await Promise.all([api.comfyWorkflowFields(path, off), api.comfyWorkflowGroups(path)]);
          // 模板命中＝白名单收窄（def 同步改基线），同 motion/workshop 口径；getPath 已是解析后真实 path
          const hit = cfg.tplHit ? cfg.tplHit() : null;
          const T = WF_TPL();
          const filt = hit && T ? T.filterFields(fs, hit.mode.fields) : { list: fs, missing: [] };
          tplMissing = filt.missing;
          fields = filt.list; groups = gm.groups;
          loadedPath = path; loadedOffSig = offSig;
          loadErr = "";
          if (pathChanged) pinsOpen = false; // 换工作流：常用区回落折叠（仅切组开关不重置）
        } catch (error) {
          fields = []; groups = [];
          loadErr = "读参数失败：" + (error?.message || error);
          paint();
          return;
        }
      }
      paint();
    }
    btn.reload = () => (ownsModal() ? render() : Promise.resolve()); // 仅弹层开着时刷新（换模式经 setToken→onChange 走这条）
    return btn;
  }

  // 手动添加的自定义卡片（不走 IMG- 条目）持久化在 剧集/<EP>/手动资产.md，
  // 一行一张卡 `- ID | 名称 | 类型标签`；不污染 资产生图提示词.md。
  // 旧 localStorage 数据读出时自动并入落盘（迁移一次）。
  const MANUAL_ASSETS_FILE = "手动资产.md";
  const MANU_ASSETS_KEY_PREFIX = "manshiguang:story:manual-assets";
  function parseManualAssets(text) {
    const out = [];
    const seen = new Set();
    String(text || "").split("\n").forEach((line) => {
      if (!line.startsWith("- ")) return;
      const parts = line.slice(2).split("|").map((s) => s.trim());
      if (!parts[0] || seen.has(parts[0])) return;
      seen.add(parts[0]);
      out.push({ id: parts[0], name: parts[1] || "", tag: parts[2] || "" });
    });
    return out;
  }
  function serializeManualAssets(arr) {
    const head = [
      "# 手动资产卡",
      "",
      "> 由「资产确认台 · ＋ 新增卡片」维护：一行一张卡 `- ID | 名称 | 类型标签`。",
      "> 手动卡不参与批量出图；直接改本文件刷新即生效，删行即删卡（图片另在确认台删）。",
      "",
    ];
    return head.concat(arr.map((a) => `- ${a.id} | ${a.name || ""} | ${a.tag || ""}`)).join("\n") + "\n";
  }
  async function readManualAssets(epName) {
    let list = [];
    try {
      const data = await FS.readText(state.token, `剧集/${epName}/${MANUAL_ASSETS_FILE}`);
      list = parseManualAssets(data.text);
    } catch (error) {
      if (error?.name !== "NotFoundError") throw error;
    }
    const legacyKey = `${MANU_ASSETS_KEY_PREFIX}:${state.token}:${epName}`;
    let legacy = [];
    try { legacy = JSON.parse(localStorage.getItem(legacyKey) || "[]") || []; } catch (_) {}
    if (legacy.length) {
      legacy.forEach((m) => {
        if (m?.id && !list.some((i) => i.id === m.id)) list.push({ id: m.id, name: m.name || "", tag: m.tag || "" });
      });
      try {
        await FS.writeText(state.token, `剧集/${epName}/${MANUAL_ASSETS_FILE}`, serializeManualAssets(list));
        localStorage.removeItem(legacyKey);
      } catch (_) { /* 写失败保留 localStorage，下次再迁 */ }
    }
    return list;
  }
  async function writeManualAssets(epName, arr) {
    await FS.writeText(state.token, `剧集/${epName}/${MANUAL_ASSETS_FILE}`, serializeManualAssets(arr));
  }

  /* ---- 资产启用/禁用：禁用集落盘每集一张 sidecar（一行一个被禁 ID，原样存）---- */
  // 两张表，语义各管一段、互不关联：
  //   禁用资产.md（scope visual/prompts）——视觉条目禁→过滤生图提示词文本输入；IMG 条目禁→不进 02 确认台出图。
  //   禁用出片.md（scope export）——本集该资产不进「03 出片」（不参与自动匹配、不出现在选资产下拉、已挂槽位置灰不投喂）。
  const DISABLED_ASSETS_FILE = "禁用资产.md";
  const DISABLED_EXPORT_FILE = "禁用出片.md";
  function parseDisabledAssets(text) {
    const seen = new Set();
    String(text || "").split("\n").forEach((line) => {
      if (!line.startsWith("- ")) return;
      const id = line.slice(2).split("|")[0].trim();
      if (id) seen.add(id);
    });
    return [...seen];
  }
  function serializeDisabledAssets(ids, file) {
    const head = file === DISABLED_EXPORT_FILE ? [
      "# 禁用出片",
      "",
      "> 由「02 资产确认台」卡上的「禁用出片」按钮维护：一行一个被禁的资产 ID（IMG-… 或手动卡 ID）。",
      "> 被禁资产不进「03 出片」：不参与自动匹配、不出现在「从资产选」下拉、已挂进单元的参考图槽位置灰不投喂。",
      "> 与「生图提示词禁用」（禁用资产.md）无关，只影响出片这一路。删掉整行＝重新启用。",
      "",
    ] : [
      "# 禁用资产",
      "",
      "> 由「02 视觉设定 / 生图提示词」卡上的「启用/禁用」按钮维护：一行一个被禁的资产 ID。",
      "> 禁视觉条目（如 CHAR-陈诚）会连带去掉它派生的出图条目（含造型，按同族段前缀匹配）；",
      "> 禁 IMG 条目只去掉那一条。被禁的条目不进「资产确认台」，也不参与批量出图。删掉整行＝重新启用。",
      "",
    ];
    const uniq = [...new Set(ids.map((s) => String(s).trim()).filter(Boolean))];
    return head.join("\n") + (uniq.length ? "\n" : "") + uniq.map((id) => `- ${id}`).join("\n") + "\n";
  }
  async function readDisabledAssets(epName, file = DISABLED_ASSETS_FILE) {
    // 读失败退空集＝全部启用，绝不因禁用文件损坏拦掉整个查看区渲染（同 readVoiceBinds）。
    try {
      const data = await FS.readText(state.token, `剧集/${epName}/${file}`);
      return new Set(parseDisabledAssets(data.text));
    } catch (_) { return new Set(); }
  }
  // 切换某 ID 的禁用态：在集合里就删、不在就加，写回对应文件并返回新集合。
  async function toggleDisabledAsset(epName, id, disabledSet, file = DISABLED_ASSETS_FILE) {
    const next = new Set(disabledSet);
    if (next.has(id)) next.delete(id); else next.add(id);
    await FS.writeText(state.token, `剧集/${epName}/${file}`, serializeDisabledAssets([...next], file));
    return next;
  }

  /* ---- 03 出片参考图槽位：卡上的手动改动落盘，刷新不丢 ---- */
  // 一行一单元：`- <单元ID> | <picture>:<资产ID|LOCAL 文件名>,…`。资产ID＝跟随 02 该资产最新采用图；
  // `LOCAL-` 开头＝卡上本地上传的图（同集 assets/ 里的精确文件）。没记录＝按分镜自动匹配；记录为空＝该单元不喂参考图。
  const VIDEO_REFS_FILE = "出片参考图.md";
  const LOCAL_REF_PREFIX = "LOCAL";
  const isLocalRefId = (id) => String(id || "").toUpperCase().startsWith(`${LOCAL_REF_PREFIX}-`);
  function parseUnitRefs(text) {
    const out = {};
    String(text || "").split("\n").forEach((line) => {
      if (!line.startsWith("- ")) return;
      const parts = line.slice(2).split("|");
      const unitId = (parts[0] || "").trim();
      if (!unitId) return;
      const slots = [];
      (parts[1] || "").split(",").forEach((tok) => {
        const m = /^(\d+):(.*)$/.exec(tok.trim());
        if (m) slots.push({ picture: Number(m[1]), id: m[2].trim() });
      });
      out[unitId] = slots;
    });
    return out;
  }
  function serializeUnitRefs(map) {
    const head = [
      "# 出片参考图槽位",
      "",
      "> 由「03 分镜出片」卡上改参考图时自动维护：一行一个单元，`- 单元ID | Picture:资产ID,…`。",
      "> 资产ID＝跟随 02 该资产最新采用图；`LOCAL-` 开头＝卡上本地上传的图（文件在同集 assets/）。",
      "> 删掉整行＝该单元回到按分镜自动匹配；行里没有槽位＝该单元不喂参考图。",
      "",
    ];
    const lines = Object.keys(map).filter((k) => Array.isArray(map[k]))
      .map((k) => `- ${k} | ${map[k].map((s) => `${s.picture}:${s.id}`).join(",")}`);
    return head.concat(lines).join("\n") + "\n";
  }
  // 读失败（含缺文件）一律退成全表空＝纯自动匹配，不硬拦出片渲染。
  async function readUnitRefs(epName) {
    try {
      return parseUnitRefs((await FS.readText(state.token, `剧集/${epName}/${VIDEO_REFS_FILE}`)).text);
    } catch (_) {
      return {};
    }
  }
  async function writeUnitRefs(epName, map) {
    await FS.writeText(state.token, `剧集/${epName}/${VIDEO_REFS_FILE}`, serializeUnitRefs(map));
  }
  // 卡上槽位 → 记录条目：picture 用槽位自己的编号（删中间一张后仍标原来的 P，不重排），
  // 没匹配到资产的槽写空 id（`3:`）保住占位。
  function slotsToRefs(slots) {
    return (slots || []).map((s) => ({ picture: s.picture || 1, id: s.refId || "" }));
  }
  // 新加槽位的 Picture 编号：现有最大 +1（删过中间槽后不按长度算，避免编号撞车）。
  function nextPicture(slots) {
    return (slots || []).reduce((mx, s) => Math.max(mx, Number(s.picture) || 0), 0) + 1;
  }
  // 本地上传图落盘名：`LOCAL-<单元ID>-<n>.<ext>`，取第一空位（同 ID 重传留历史，latestAdopted 那套序号规则不参与）。
  async function nextLocalRefName(epName, unitId, mime) {
    let files = [];
    try {
      files = (await FS.listDir(state.token, `剧集/${epName}/${ASSETS_DIR}`)).files.map((f) => f.name);
    } catch (_) { /* 目录还不存在，从 1 开始 */ }
    const ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" }[mime] || "png";
    const base = `${LOCAL_REF_PREFIX}-${unitId}`;
    const owned = files.filter((n) => new RegExp(`^${escapeRegExp(base)}-\\d+\\.(png|jpe?g|webp|gif)$`, "i").test(n));
    let n = 1;
    while (owned.some((x) => x.toLowerCase() === `${base}-${n}.${ext}`.toLowerCase())) n++;
    return `${base}-${n}.${ext}`;
  }

  // 当前后端就绪？（api 看图片 API 配置；comfy 看 ComfyUI 配置 + 已勾选工作流）
  function confirmBackendReady() {
    if (confirmBackend === "comfy") return IMG.comfyReady();
    const active = IMG.activeImageProfile();
    return IMG.resolveImageConfig(active ? active.id : "", "").ready;
  }

  // 出图比例：取该条目所属类型页签确认过的 view → 该档 ratio（查不到退 16:9）。
  // 模块级共享：确认台与生图提示词行内「生成」都走它，口径一致。
  function assetRatioOf(item) {
    const t = classifyAssetItem(item);
    if (!t) return specSaved?.image?.view === "single" ? "9:16" : "16:9";
    const view = specSaved?.["image:" + t.id]?.view || t.viewDef;
    const opt = t.views.find((v) => v.value === view);
    return opt?.ratio || "16:9";
  }

  // 出一张图 → 可写盘 Blob（按当前后端分发）。缺配置/工作流时 throw 中文。
  // 正文只喂英文段（`bodyEn`）：「中英结合」条目里中文对照段不参与出图，否则模型会把汉字当画面文字。
  async function generateOne(item, ctx, signal) {
    const { ep } = ctx;
    const prompt = item.bodyEn || item.body;
    const aspectRatio = ctx.ratioOf ? ctx.ratioOf(item) : (ctx.aspectRatio || "16:9");
    if (confirmBackend === "comfy") {
      const imgWf = wfSelPath(confirmComfyWorkflow); // 选择项＝token，按解析后真实 path 取覆写/关组/垫默认值
      if (!imgWf) throw new Error("ComfyUI 没选工作流，请到顶部「ComfyUI 工作流」下拉选一个。");
      const offGroups = await resolveOffGroups(imgWf, wfOffImage, WF_IMAGE_OFF_KEY, wfSelHit(confirmComfyWorkflow));
      const result = await IMG.generateImageComfy({
        prompt,
        workflowPath: imgWf,
        paramEdits: wfSubmitEdits(confirmComfyWorkflow, wfParamsImage[imgWf]),
        offGroups, authoritative: confirmComfyAuth,
        // 批量并发时 story-img 侧从池里挑空闲机（worker 数已按池大小封顶）。
        backend: ctx.backend || "auto",
        signal,
      });
      const blob = await IMG.resultToBlob(result, signal);
      if (result.comfySource) blob.comfySource = result.comfySource; // 存盘成功后据此删除 ComfyUI 输出目录原件
      return blob;
    }
    const result = await IMG.generateImage({
      prompt, aspectRatio: confirmImageRatio || aspectRatio, imageSize: confirmImageSize,
      profileId: confirmApiTransit || undefined,
      model: confirmApiModel || undefined,
      signal,
    });
    return await IMG.resultToBlob(result, signal);
  }

  // 某 ID 已存哪些图片文件（`<id>.png`/`<id>-2.png`…），返回最新一个文件名；目录没有/读失败→空。
  // 「最新」＝先比文件修改时间、再比 -N 序号：只按序号取最大时，手动删图后重传会补进小序号空位
  // （nextAssetName），显示会稳定停在没删干净的更大序号那张旧图上。单候选零额外扫描。
  async function latestAdopted(epName, imgId) {
    let files;
    try {
      files = (await FS.listDir(state.token, `剧集/${epName}/${ASSETS_DIR}`)).files.map((f) => f.name);
    } catch (_) {
      return "";
    }
    const candidates = files.filter((n) => {
      const m = new RegExp(`^${escapeRegExp(imgId)}(-\\d+)?\\.(png|jpe?g|webp|gif)$`, "i");
      return m.test(n);
    });
    if (!candidates.length) return "";
    if (candidates.length === 1) return candidates[0];
    const num = (n) => { const m = /-(\d+)\./.exec(n); return m ? Number(m[1]) : 1; };
    const times = {};
    try {
      for (const f of (await FS.listDirDetail(state.token, `剧集/${epName}/${ASSETS_DIR}`, candidates)).files) times[f.name] = f.lastModified || 0;
    } catch (_) { /* 拿不到时间戳退化成按序号 */ }
    candidates.sort((a, b) => ((times[a] || 0) - (times[b] || 0)) || (num(a) - num(b)) || a.localeCompare(b));
    return candidates[candidates.length - 1];
  }

  // 「剧本转分镜 · 附带已采用图」：按已知资产 ID 一次性取每个 IMG-ID / 手动卡的最新采用图文件名。
  // 口径同 latestAdopted（mtime 优先、-N 序号兜底），但只扫一遍目录；**按已知 ID 精确匹配文件名**——
  // 从文件名反推 ID 会把 `IMG-VAR-CHENCHENG-12.png` 的「-12」当成版本号切掉。
  async function adoptedMap(epName, ids) {
    let files = [];
    try { files = (await FS.listDir(state.token, `剧集/${epName}/${ASSETS_DIR}`)).files.map((f) => f.name); } catch (_) { return {}; }
    const num = (n) => { const m = /-(\d+)\./.exec(n); return m ? Number(m[1]) : 1; };
    const owned = [];
    const reBy = {};
    (ids || []).forEach((id) => {
      const re = new RegExp(`^${escapeRegExp(id)}(-\\d+)?\\.(png|jpe?g|webp|gif)$`, "i");
      reBy[String(id).toUpperCase()] = re;
      files.forEach((n) => { if (re.test(n) && !owned.includes(n)) owned.push(n); });
    });
    const times = {};
    if (owned.length) {
      try {
        for (const f of (await FS.listDirDetail(state.token, `剧集/${epName}/${ASSETS_DIR}`, owned)).files) times[f.name] = f.lastModified || 0;
      } catch (_) { /* 无时间戳退序号 */ }
    }
    const pick = {};
    Object.keys(reBy).forEach((id) => {
      const cands = owned.filter((n) => reBy[id].test(n));
      if (!cands.length) return;
      cands.sort((a, b) => ((times[a] || 0) - (times[b] || 0)) || (num(a) - num(b)) || a.localeCompare(b));
      pick[id] = cands[cands.length - 1];
    });
    return pick;
  }

  // 03 分镜「参考」正文按禁用集过滤：视觉设定.md 切非 IMG- 视觉条目、资产生图提示词.md 切 IMG- 条目，
  // 其余文件原样。禁用＝用户明确不要这个资产，作参考喂进去会重新诱导模型写它（与「附带已采用图」排除禁用同口径）。
  // 返回 { text, removed }；读禁用集失败退原文。
  async function filterRefByDisabled(epName, refName, refText) {
    if (!refText || (refName !== "视觉设定.md" && refName !== "资产生图提示词.md")) return { text: refText, removed: 0 };
    let disabled;
    try { disabled = await readDisabledAssets(epName); } catch (_) { return { text: refText, removed: 0 }; }
    if (!disabled.size) return { text: refText, removed: 0 };
    if (refName === "视觉设定.md") {
      const ids = new Set([...disabled].filter((id) => !/^IMG-/.test(id)));
      return ids.size ? RENDER.filterVisualDisabled(refText, ids) : { text: refText, removed: 0 };
    }
    const ids = new Set([...disabled].filter((id) => /^IMG-/.test(id)).map((id) => id.toUpperCase()));
    return ids.size ? RENDER.filterPromptDisabled(refText, ids) : { text: refText, removed: 0 };
  }

  // 本集「剧本转分镜」要附带的采用图：有图且未禁用的一律附（命中的排前）→ 压缩 dataURL → 受总量约束。
  // budgetB64：留给采用图的字节额度——手动传的照片（pickedImages）走同一份请求体预算，
  // 生成前按「3.5MB − 手动照片已占」把额度传进来，否则两路各自 3.5MB 会顶破代理 4MiB 上限。
  // 返回 { rows, manifest, images, dropped, totalRows } 供 buildContext 拼进 user、images 交给 generate。
  async function collectAdoptedForBoard(epName, sourceText, limit, budgetB64) {
    let assetItems = [];
    try { assetItems = RENDER.parseAssetPrompts((await FS.readText(state.token, `剧集/${epName}/资产生图提示词.md`)).text).items; } catch (_) {}
    let manuals = [];
    try { manuals = await readManualAssets(epName); } catch (_) {}
    const pickMap = await adoptedMap(epName, [...assetItems, ...manuals].map((a) => a.id));
    const rowsOf = (assets, mansList) => RENDER.buildAdoptedManifest(assets, mansList, pickMap);
    let disabled = new Set();
    try { disabled = new Set(await readDisabledAssets(epName)); } catch (_) {}
    const allRows = rowsOf(assetItems, manuals).filter((r) => !disabled.has(r.id));
    const picked = RENDER.pickImgIds(sourceText, allRows);
    // 命中素材的排前，其余「有图且未禁用」的一律补齐——不再只附命中的（卡名是拼接词时
    // 「陈诚公寓过道」这类永远匹配不上剧本用词，会漏图）。额度不够时先丢没点名的。
    const withImg = allRows.filter((r) => r.hasImage);
    const hit = new Set(picked.map((x) => String(x).toUpperCase()));
    const rows = [...withImg.filter((r) => hit.has(r.id)), ...withImg.filter((r) => !hit.has(r.id))];
    // 压缩 + 总量约束：超出时按顺序丢尾（先保角色再保场景/道具：类型排序已由清单顺序给定）。
    const MAX_IMG = limit || 10;
    // budgetB64 传进来时＝采用图可用额度（手动照片已占后剩余）；夹到 [0, 3.5MB]。
    // 未传（undefined）＝整份 3.5MB。≤0 时下面循环仍保「至少一张」（首图不看预算），
    // 但手动照片自身封顶 3.5MB + 一张采用图 ≈300KB 仍 <4MiB，不会 413。
    const MAX_TOTAL_B64 = typeof budgetB64 === "number"
      ? Math.min(3.5 * 1024 * 1024, Math.max(0, budgetB64))
      : 3.5 * 1024 * 1024;
    const images = [];
    const kept = [];
    let total = 0;
    for (const row of rows) {
      if (kept.length >= MAX_IMG) break;
      let dataUrl = "";
      try {
        const file = await FS.readBlob(state.token, `剧集/${epName}/${ASSETS_DIR}/${row.file}`);
        dataUrl = await GEN.downscaleToDataUrl(file, 1024, 0.8);
      } catch (_) { dataUrl = ""; }
      if (!dataUrl) continue;
      if (total + dataUrl.length > MAX_TOTAL_B64 && kept.length) break;
      total += dataUrl.length;
      kept.push(row);
      images.push(dataUrl);
    }
    // 清单与 images 必须一一对应（序号＝挂图顺序）：重排成 kept。
    return {
      rows: kept,
      manifest: RENDER.formatAdoptedManifest(kept, true),
      dropped: rows.length - kept.length,
      totalRows: rows.length,
      images,
    };
  }

  function escapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // 本集 assets/ 里属于该 IMG-ID 的全部图文件名（`<id>[-N].*`）。
  async function listAssetImages(epName, imgId) {
    let files = [];
    try {
      files = (await FS.listDir(state.token, `剧集/${epName}/${ASSETS_DIR}`)).files.map((f) => f.name);
    } catch (_) { return []; }
    const re = new RegExp(`^${escapeRegExp(imgId)}(-\\d+)?\\.(png|jpe?g|webp|gif)$`, "i");
    return files.filter((n) => re.test(n));
  }

  // 删掉该 IMG-ID 的全部图，返回删除数（真删、不可恢复）。
  async function removeAssetImages(epName, imgId) {
    const names = await listAssetImages(epName, imgId);
    for (const n of names) await FS.removeFile(state.token, `剧集/${epName}/${ASSETS_DIR}/${n}`);
    return names.length;
  }

  // 下一空位文件名：`<id>.png` → `<id>-2.png` → …（不覆盖历史）。
  async function nextAssetName(epName, imgId) {
    let files = [];
    try {
      files = (await FS.listDir(state.token, `剧集/${epName}/${ASSETS_DIR}`)).files.map((f) => f.name);
    } catch (_) { /* 目录还不存在，空 */ }
    const owned = files.filter((n) => new RegExp(`^${escapeRegExp(imgId)}(-\\d+)?\\.(png|jpe?g|webp|gif)$`, "i").test(n));
    let n = 2;
    while (owned.includes(`${imgId}-${n}.png`)) n++;
    return owned.length ? `${imgId}-${n}.png` : `${imgId}.png`;
  }

  /* ---- 人物音色绑定（02 绑 → 03 出片喂工作流音频槽）----
     两条边界（详见 docs/story.md「人物音色绑定」）：
     ① voice_id 只存不喂——03 没有 TTS 环节，绑了没有消费方，纯作人物配音备注；
     ② 参考音频只在 ComfyUI 后端注入，视频 API 请求体（story-video buildVideoBody）没有音频字段。
     音频落本集新目录 voices/，不复用 assets/：上面四个图 helper 扩展名写死 png|jpe?g|webp|gif，
     混进去会把「已采用/删图」语义搅浑。 */
  const VOICES_DIR = "voices";
  const VOICE_BIND_FILE = "角色音色.md";
  // 按集缓存 sidecar 全表（弹层保存后要拿旧值合并，不能只靠自己读到的片段）。
  const voiceBindsCache = {};
  const VOICE_EXT_ALT = "mp3|wav|ogg|m4a|aac|flac|opus"; // 对齐画布 MEDIA_EXT_RE.audio，去 webm 免与视频混
  const VOICE_EXT_RE = new RegExp(`\\.(${VOICE_EXT_ALT})$`, "i");
  const voiceNameRe = (imgId) => new RegExp(`^${escapeRegExp(imgId)}(-\\d+)?\\.(${VOICE_EXT_ALT})$`, "i");

  // 本集 voices/ 全部音频文件名（缺目录＝空表，不硬拦渲染）。
  async function listEpisodeVoices(epName) {
    try {
      return (await FS.listDir(state.token, `剧集/${epName}/${VOICES_DIR}`)).files.map((f) => f.name);
    } catch (_) {
      return [];
    }
  }

  // 该 IMG-ID 最新音频版本（mtime 优先、序号兜底，镜像 latestAdopted）。files 可传入省一次 listDir。
  async function latestVoice(epName, imgId, files) {
    const list = files || (await listEpisodeVoices(epName));
    const re = voiceNameRe(imgId);
    const candidates = list.filter((n) => re.test(n));
    if (!candidates.length) return "";
    if (candidates.length === 1) return candidates[0];
    const num = (n) => { const m = /-(\d+)\./.exec(n); return m ? Number(m[1]) : 1; };
    const times = {};
    try {
      for (const f of (await FS.listDirDetail(state.token, `剧集/${epName}/${VOICES_DIR}`, candidates)).files) times[f.name] = f.lastModified || 0;
    } catch (_) { /* 拿不到时间戳退化成按序号 */ }
    candidates.sort((a, b) => ((times[a] || 0) - (times[b] || 0)) || (num(a) - num(b)) || a.localeCompare(b));
    return candidates[candidates.length - 1];
  }

  // 上传文件名/mime → 受支持的音频扩展名，认不出退 mp3。
  function voiceExtOf(file) {
    const byName = /\.([a-z0-9]+)$/i.exec(String(file?.name || ""));
    if (byName && VOICE_EXT_RE.test(byName[0])) return byName[1].toLowerCase();
    const type = String(file?.type || "").toLowerCase();
    if (type.includes("wav")) return "wav";
    if (type.includes("ogg")) return "ogg";
    if (type.includes("flac")) return "flac";
    if (type.includes("aac")) return "aac";
    if (type.includes("mp4") || type.includes("m4a")) return "m4a";
    return "mp3";
  }

  // 下一空位音频名：`<id>.mp3` → `<id>-2.mp3` → …（同扩展名查重，不覆盖历史）。
  async function nextVoiceName(epName, imgId, ext) {
    const suffix = ext || "mp3";
    const files = await listEpisodeVoices(epName);
    const first = `${imgId}.${suffix}`;
    if (!files.includes(first)) return first;
    let n = 2;
    while (files.includes(`${imgId}-${n}.${suffix}`)) n++;
    return `${imgId}-${n}.${suffix}`;
  }

  // 删该 IMG-ID 的全部音频版本，返回删除数（真删、不可恢复，同 removeAssetImages 语义）。
  async function removeVoices(epName, imgId) {
    const files = await listEpisodeVoices(epName);
    const re = voiceNameRe(imgId);
    const names = files.filter((n) => re.test(n));
    for (const n of names) await FS.removeFile(state.token, `剧集/${epName}/${VOICES_DIR}/${n}`);
    return names.length;
  }

  // 落盘一段参考音频，返回最终文件名。
  async function saveVoiceBlob(epName, imgId, file) {
    const name = await nextVoiceName(epName, imgId, voiceExtOf(file));
    await FS.writeBinary(state.token, `剧集/${epName}/${VOICES_DIR}/${name}`, file, file.type || "audio/mpeg");
    return name;
  }

  /* sidecar：`剧集/<EP>/角色音色.md`，一行一条
     `- IMG-CHAR-CHEN-01 | voice:male-qn-qingse | 音频:IMG-CHAR-CHEN-01-2.mp3`
     两段都可空、顺序不敏感；两段全空视同无行。 */
  function parseVoiceBinds(text) {
    const out = {};
    String(text || "").split("\n").forEach((line) => {
      if (!line.startsWith("- ")) return;
      const parts = line.slice(2).split("|").map((s) => s.trim());
      const id = parts[0];
      if (!id || out[id]) return;
      const rec = { voiceId: "", audioFile: "" };
      parts.slice(1).forEach((tok) => {
        const m = /^(voice|音频)\s*[:：]\s*(.*)$/i.exec(tok);
        if (!m) return;
        const val = m[2].trim();
        if (/^voice$/i.test(m[1])) rec.voiceId = val; else rec.audioFile = val;
      });
      if (rec.voiceId || rec.audioFile) out[id] = rec;
    });
    return out;
  }
  function serializeVoiceBinds(map) {
    const head = [
      "# 人物音色绑定",
      "",
      "> 由「02 资产确认台 · 音色」维护：一行一条 `- IMG-ID | voice:TTS音色ID | 音频:voices 目录里的文件名`。",
      "> 音频段＝03 ComfyUI 出片时喂进工作流音频槽的参考音色；voice 段只是配音备注，暂不参与生成。",
      "> 两段都可留空；删整行＝该人物不绑音色。直接改本文件刷新即生效。",
      "",
    ];
    const lines = Object.keys(map)
      .filter((k) => map[k] && (map[k].voiceId || map[k].audioFile))
      .map((k) => `- ${k} | voice:${map[k].voiceId || ""} | 音频:${map[k].audioFile || ""}`);
    return head.concat(lines).join("\n") + "\n";
  }
  // 读失败（含缺文件）一律退空表＝全人物都没绑，不硬拦确认台/出片渲染。
  async function readVoiceBinds(epName) {
    try {
      return parseVoiceBinds((await FS.readText(state.token, `剧集/${epName}/${VOICE_BIND_FILE}`)).text);
    } catch (_) {
      return {};
    }
  }
  async function writeVoiceBinds(epName, map) {
    await FS.writeText(state.token, `剧集/${epName}/${VOICE_BIND_FILE}`, serializeVoiceBinds(map));
  }
  // 单条 upsert：两段都空＝删行。返回改后的全表，调用方可直接拿去刷新。
  async function setVoiceBind(epName, imgId, rec) {
    const map = await readVoiceBinds(epName);
    const clean = { voiceId: String(rec?.voiceId || "").trim(), audioFile: String(rec?.audioFile || "").trim() };
    if (clean.voiceId || clean.audioFile) map[imgId] = clean; else delete map[imgId];
    await writeVoiceBinds(epName, map);
    voiceBindsCache[epName] = map;
    return map;
  }

  // 由资产 items 建「该人物绑了什么音色」表：sidecar 钉名优先，人物卡没钉名退 voices/ 现扫
  // （手放一个 <id>.mp3 进目录也能发现，文件系统派生兜底，同图 latestAdopted 习惯）。
  // 人物判定与卡面同一口径 classifyAssetItem（含段落标题兜底）。
  // 02 确认台与 03 出片都调它——03 可能不经 02 直接打开，故自己建表、不依赖 02 的缓存。
  async function buildVoiceByItem(epName, items) {
    const binds = await readVoiceBinds(epName);
    voiceBindsCache[epName] = binds;
    const files = await listEpisodeVoices(epName);
    const out = {};
    const seen = new Set();
    await Promise.all((items || []).filter((i) => i && i.id && !seen.has(i.id) && seen.add(i.id)).map(async (item) => {
      const b = binds[item.id] || {};
      const isChar = classifyAssetItem(item)?.id === "char";
      const audioFile = b.audioFile || (isChar ? await latestVoice(epName, item.id, files) : "");
      const voiceId = b.voiceId || "";
      if (audioFile || voiceId) out[item.id] = { audioFile, voiceId };
    }));
    return out;
  }

  // 按候选 IMG-ID 集合查音色绑定（保存分镜注入用）：sidecar 钉名优先，IMG-CHAR/LOOK 没钉名退 voices/ 现扫。
  // 键一律大写，返回 { "IMG-…": {audioFile, voiceId} }，只收有绑定的。口径同 buildVoiceByItem，只是候选来自分镜正文而非资产 items。
  async function voiceBindsMap(epName, ids) {
    const raw = await readVoiceBinds(epName);
    const binds = {};
    Object.keys(raw).forEach((k) => { binds[k.toUpperCase()] = raw[k]; });
    const files = await listEpisodeVoices(epName);
    const out = {};
    const uniq = [...new Set((ids || []).map((x) => String(x).toUpperCase()))];
    for (const id of uniq) {
      const b = binds[id] || {};
      const audioFile = b.audioFile || (/^IMG-(CHAR|LOOK)/.test(id) ? (await latestVoice(epName, id, files)) || "" : "");
      const voiceId = b.voiceId || "";
      if (audioFile || voiceId) out[id] = { audioFile, voiceId };
    }
    return out;
  }

  // 生成 H3 分镜时把绑定表喂给模型，<Audio N> 才写得确定（不喂的话模型只见过图没见过
  // 绑定，给不给 Audio 全凭猜——这正是「传了音频但正文没 Audio 行」的根因）。
  // candidateIds 取已采用清单 IMG-ID；sidecar 里多出来的也一并列（新单元可能引用清单外资产）。
  async function voiceBindingBlock(epName, candidateIds) {
    try {
      const raw = await readVoiceBinds(epName);
      const ids = [...new Set((candidateIds || []).concat(Object.keys(raw)).map((x) => String(x).toUpperCase()))];
      const map = await voiceBindsMap(epName, ids);
      const rows = ids.filter((id) => map[id] && map[id].audioFile)
        .map((id) => "- " + id + "：音频文件 " + map[id].audioFile);
      if (!rows.length) return "";
      return "【本集已绑参考音色】（创作者在资产确认台为下列 IMG-ID 上传了参考音色音频）\n"
        + rows.join("\n")
        + "\n写单元时：「主体映射」行把 <Subject N> 绑到的 IMG-ID 若在上表，必须**紧贴**该主体定义行的下一行（中间不空行）写"
        + " `<Audio k> is the voice-timbre reference for <Subject N> (Sx), male/female voice, follow its tone and speaking rhythm.`"
        + "（性别听不出就省略 male/female voice）；retention_analysis 字段行行尾只写冒号、条目从下一行起，"
        + "并在对应 Subject 条目行**下一行紧贴**补"
        + " `<Audio k> (Sx): reference - follow vocal timbre and pace, do not copy the original audio recording.`。"
        + "每单元最多 3 段 Audio（H3 上限），编号各自从 1 起；有 <Audio> 的主体不再写内联 always uses one fixed voice；"
        + "入画但不说话、绑了音频的角色照样写 Audio 并保留 stays silent；上表没有的 IMG-ID 一律不凭空加 <Audio>。"
        + "另外：正文引用的最大 <Picture N> 不得超过本单元实际挂图张数（道具没挂图就纯文字写，不编越界编号）；"
        + "每个单元的代码块前必须有 `### H3 提示词` 与 `### 中文对照` 两行小节标题，漏写下游工作台会显示「缺正文」。";
    } catch (_) {
      return "";
    }
  }

  async function renderConfirm(host, text) {
    const manualMode = isManualMode(); // 手动模式不出图：批量栏撤掉、状态文案改「待上传」（statBar 先于 batch 构建，声明必须在这里）
    // 轻量加载态：一行居中小字，不用 .file-note 那种 40px 虚线大框（读已采用图期间一闪，大框很突兀）。
    host.replaceChildren(el("div", "confirm-loading", "正在整理资产…"));
    const ep = currentEpisode();
    if (!ep) {
      host.replaceChildren(el("div", "file-note", noEpHint()));
      return;
    }
    const parsed = RENDER.parseAssetPrompts(text);
    const disabled = await readDisabledAssets(ep.name);
    // 「禁用出片」另一张表：只影响 03 出片，卡保留可见+置灰标禁用态（与本卡出图/生图提示词禁用无关）。
    const exportOff = await readDisabledAssets(ep.name, DISABLED_EXPORT_FILE);
    const seen = new Set();
    // 禁用集过滤：被禁的 IMG 条目不进确认台、不参与批量出图（精确匹配自身 ID；视觉 tab 禁的 CHAR-/SCENE- 等与这无关）。
    const items = parsed.items.filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)) && !disabled.has(i.id));
    // Merge in user-created manual cards（数据源=本集 手动资产.md）。
    const manu = await readManualAssets(ep.name);
    manu.forEach((m) => {
      if (!items.some((i) => i.id === m.id) && !disabled.has(m.id)) {
        items.push({ id: m.id, name: m.name || "", tag: m.tag || "", isManual: true, body: "" });
      }
    });
    if (!items.length) {
      // 空态也要能手动建卡：提示 + 常驻「＋ 新增卡片」按钮。
      const empty = el("div", "confirm-empty-manual");
      empty.appendChild(el("div", "file-note",
        "<strong>还没有 IMG- 条目</strong>" +
        (isManualMode()
          ? "到「生图提示词」页签点「＋ 新增条目」粘贴第三方提示词，或点下方按钮直接建卡并上传图。"
          : "先用资产生成卡「生图提示词」模式生成 <b>资产生图提示词.md</b>，或点下方按钮手动新增卡片。")
      ));
      const emptyAdd = el("button", "btn-primary confirm-add-manu", "＋ 新增卡片");
      emptyAdd.type = "button";
      emptyAdd.title = "手动新增一张资产确认卡，可指定 ID/名称/类型标签，上传本地图后采用";
      emptyAdd.addEventListener("click", () => {
        if (!state.token) { toast("先选择一个项目", true); return; }
        openManuDialog(ep.name);
      });
      empty.appendChild(emptyAdd);
      host.replaceChildren(empty);
      return;
    }

    // 出图比例：取该条目所属类型页签确认过的 view → 该档 ratio（查不到退 16:9）。
    function ratioOf(item) {
      const t = classifyAssetItem(item);
      if (!t) return specSaved?.image?.view === "single" ? "9:16" : "16:9";
      const view = specSaved?.["image:" + t.id]?.view || t.viewDef;
      const opt = t.views.find((v) => v.value === view);
      return opt?.ratio || "16:9";
    }

    // 各卡已采用图（文件系统为准，重渲染即最新）。
    const adopted = {};
    await Promise.all(items.map(async (i) => { adopted[i.id] = await latestAdopted(ep.name, i.id); }));

    // 人物音色绑定（旁表，不塞进 item 结构）。
    const voiceByItem = await buildVoiceByItem(ep.name, items);

    const adoptedCount = items.filter((i) => adopted[i.id]).length;
    // 加载占位「正在整理资产…」只在该期间显示；下面开始铺真实内容前先清掉它，
    // 否则 .file-note 虚线大框会一直杵在顶部（appendChild 不覆盖已有子节点）。
    host.replaceChildren();
    const statBar = el("div", "sp-stats");
    statBar.innerHTML =
      `<span class="sp-stat"><b>${items.length}</b>IMG 项</span>` +
      `<span class="sp-stat"><b>${adoptedCount}</b>已采用</span>` +
      `<span class="sp-stat${adoptedCount < items.length ? " is-warn" : ""}"><b>${items.length - adoptedCount}</b>${manualMode ? "待上传" : "待出图"}</span>`;

    const abortBtn = el("button", "btn-ghost btn-danger confirm-abort", "停止生成");
    abortBtn.type = "button";
    abortBtn.hidden = true;
    abortBtn.title = "中止当前出图：停掉批量「生成已勾缺图」队列，同时中止所有正在单张生成的卡片；已生成并采用的图不回收。没有出图在跑时本按钮隐藏。";
    abortBtn.addEventListener("click", () => {
      if (confirmAbort) confirmAbort.abort(); // 批量
      document.querySelectorAll(".confirm-card").forEach((c) => c._genAbort?.abort?.()); // 单张出图（反推在弹框内，关框即中止）
    });
    // 引用计数：批量与单张可能同时在跑，任一在跑就显「停止生成」，全停了才隐。
    let genCount = 0;
    const setGenActive = (on) => {
      genCount = Math.max(0, genCount + (on ? 1 : -1));
      abortBtn.hidden = genCount === 0;
    };
    host.appendChild(statBar);

    // 批量栏：出图后端切换（图片 API / ComfyUI）+ ComfyUI 工作流下拉 + 生成已勾缺图 / 全勾 / 全不勾 / 停止。
    // 手动模式＝纯手动：出图后端与批量生成整段撤掉，只留「＋ 新增卡片」（图靠各卡「上传并采用」）。
    const batch = el("div", "confirm-batch" + (manualMode ? " is-manual" : ""));

    const backRow = el("div", "confirm-backrow");
    backRow.appendChild(el("span", "task-label", "出图后端"));
    const apiBtn = el("button", "btn-ghost confirm-back" + (confirmBackend === "api" ? " is-active" : ""), "图片 API");
    apiBtn.type = "button";
    const comfyBtn = el("button", "btn-ghost confirm-back" + (confirmBackend === "comfy" ? " is-active" : ""), "ComfyUI");
    comfyBtn.type = "button";
    backRow.appendChild(apiBtn);
    backRow.appendChild(comfyBtn);
    batch.appendChild(backRow);

    // ComfyUI 工作流下拉（仅 ComfyUI 后端显示）：列当前 ComfyUI 已存工作流。
    const wfRow = el("div", "confirm-wfrow" + (confirmBackend === "comfy" ? "" : " is-hidden"));
    const wfField = el("div", "vg-field"); // 照 03：标签一行、下拉整宽一行（两行字段），其余钮底对齐
    wfField.appendChild(el("label", null, "ComfyUI 工作流"));
    const wfCombo = comboSelect([]);
    wfCombo.el.classList.add("confirm-wf-combo");
    wfField.appendChild(wfCombo.el);
    const wfNote = el("span", "task-hint confirm-wf-note", "");
    // 工作流参数覆写＝「工作流参数…」钮开 #wfModal（照 03）；getPath 交解析后真实 path →
    // 覆写/关组/置顶按 path 分桶；cfg.tplHit 供白名单收窄，cfg.setToken 供弹层内切模式回写（读参错误回显在弹层内）。
    const imgWfParams = comfyParamsRow(IMG, wfParamsImage, WF_IMAGE_PARAMS_KEY, () => wfSelPath(confirmComfyWorkflow), {
      offStore: wfOffImage, offKey: WF_IMAGE_OFF_KEY,
      authGet: () => confirmComfyAuth, authSet: (v) => { confirmComfyAuth = v; persistComfyAuth(CONFIRM_AUTH_KEY, v); },
      tplHit: () => wfSelHit(confirmComfyWorkflow),
      setToken: (tok) => {
        if (wfCombo.hasOption(tok)) { wfCombo.value = tok; return; } // 经 onChange 落选＋重播种＋重取字段
        persistConfirmComfyWorkflow(tok);
        applyTplOnSelChange(tok, wfOffImage, WF_IMAGE_OFF_KEY, (v) => { confirmComfyAuth = v; persistComfyAuth(CONFIRM_AUTH_KEY, v); });
        void imgWfParams.reload();
      },
    });
    wfCombo.onChange((p) => {
      persistConfirmComfyWorkflow(p);
      applyTplOnSelChange(p, wfOffImage, WF_IMAGE_OFF_KEY, (v) => { confirmComfyAuth = v; persistComfyAuth(CONFIRM_AUTH_KEY, v); });
      imgWfParams.reload();
    });
    wfRow.append(wfField, imgWfParams);
    // 状态注记单独一行（照 03：控件挤一行、注记落下方细分行），随 comfy 后端显隐。
    const wfInfoRow = el("div", "confirm-wfinfo" + (confirmBackend === "comfy" ? "" : " is-hidden"));
    wfInfoRow.appendChild(wfNote);
    batch.append(wfRow, wfInfoRow);

    // 图片 API：中转（已建来源卡）+ 模型 切换（仅 api 后端显示；选择只影响确认台，不写回画布）。
    const apiRow = el("div", "confirm-apirow" + (confirmBackend === "api" ? "" : " is-hidden"));
    apiRow.appendChild(el("span", "task-label", "图片 API"));
    const transitCombo = comboSelect([]);
    transitCombo.el.classList.add("confirm-transit-combo");
    const modelCombo = comboSelect([]);
    modelCombo.el.classList.add("confirm-model-combo");
    apiRow.appendChild(el("span", "task-label", "模型"));
    apiRow.appendChild(transitCombo.el);
    apiRow.appendChild(modelCombo.el);
    batch.appendChild(apiRow);

    // 图片 API 参数（比例覆写 / 画质），仅 api 后端。
    const imgParamRow = el("div", "confirm-apirow" + (confirmBackend === "api" ? "" : " is-hidden"));
    segmentInto(imgParamRow, "比例",
      [["", "跟随视图"], ["1:1", "1:1"], ["16:9", "16:9"], ["9:16", "9:16"], ["4:3", "4:3"], ["3:4", "3:4"], ["3:2", "3:2"], ["2:3", "2:3"]],
      () => confirmImageRatio, (v) => { confirmImageRatio = v; persistConfirmImageParams(); });
    segmentInto(imgParamRow, "画质",
      [["1K", "1K"], ["2K", "2K"], ["4K", "4K"]],
      () => confirmImageSize, (v) => { confirmImageSize = v; persistConfirmImageParams(); });
    batch.appendChild(imgParamRow);

    // 加载已建图片 API 中转清单 + 该中转的模型清单（默认选中当前启用中转 + 其自动模型）。
    function loadApiTransits() {
      const transits = IMG.imageTransits();
      if (!transits.length) {
        transitCombo.setOptions([]);
        modelCombo.setOptions([]);
        modelCombo.disabled = true;
        return;
      }
      const active = IMG.activeImageProfile();
      confirmApiTransit = transits.some((t) => t.id === confirmApiTransit) ? confirmApiTransit : (active ? active.id : transits[0].id);
      transitCombo.setOptions(transits.map((t) => ({ value: t.id, label: t.label + (t.active ? "（启用中）" : "") })));
      transitCombo.value = confirmApiTransit;
      // 模型下拉只列「已启用」的模型（t.models＝selected−disabled，源头 story-img 同画布两态口径）；
      // 每个选项名后追加「（单价 · 分辨率）」（画布同源），只抄到价没抄到分辨率的显单价，两表都没有的显裸名。
      // 默认＝画布自动挑的（若在启用集）否则第一个启用项。
      const modelOpts = (transitId) => {
        const t = transits.find((x) => x.id === transitId);
        const base = t ? t.base : "";
        return ((t?.models) || []).map((m) => ({ value: m, label: m + (IMG.priceSpecLabel?.(base, m) ?? IMG.priceLabel(base, m)) }));
      };
      const clampToChecked = (def) => {
        const list = (transits.find((x) => x.id === confirmApiTransit)?.models) || [];
        if (!list.length) return "";
        return list.includes(def) ? def : list[0];
      };
      transitCombo.onChange((id) => {
        confirmApiTransit = id;
        const candidates = modelOpts(id);
        modelCombo.setOptions(candidates.length ? candidates : [{ value: "", label: "（该中转没有启用模型）" }]);
        modelCombo.disabled = !candidates.length;
        const def = clampToChecked(IMG.transitDefaultModel(id));
        modelCombo.value = candidates.some((c) => c.value === confirmApiModel) ? confirmApiModel : def;
        confirmApiModel = modelCombo.value;
        persistConfirmApi();
      });
      // 首次进 api 后端：把该中转勾选的模型填进下拉、默认自动模型。
      const firstModels = modelOpts(confirmApiTransit);
      modelCombo.setOptions(firstModels.length ? firstModels : [{ value: "", label: "（该中转没有启用模型）" }]);
      modelCombo.disabled = !firstModels.length;
      confirmApiModel = clampToChecked(IMG.transitDefaultModel(confirmApiTransit));
      modelCombo.value = confirmApiModel;
      modelCombo.onChange((m) => { confirmApiModel = m; persistConfirmApi(); });
      persistConfirmApi();
      apiRow._loaded = true;
    }

    const all = el("button", "btn-primary confirm-all", "生成已勾缺图");
    all.type = "button";
    all.title = "只生成下方打勾的缺图卡片；不想出哪张就叉掉那张的勾";
    const selectAll = el("button", "btn-ghost confirm-check-all", "全勾");
    selectAll.type = "button";
    const selectNone = el("button", "btn-ghost confirm-check-none", "全不勾");
    selectNone.type = "button";

    // 「新增自定义卡片」按钮：手填 ID/名/标签，上传本地图直接采用。标签用于区分类型（视觉/道具/场等）。
    const addManuBtn = el("button", "btn-ghost confirm-add-manu", "＋ 新增卡片");
    addManuBtn.type = "button";
    addManuBtn.title = "手动新增一张资产确认卡，可指定 ID/名称/类型标签，上传本地图后采用";

    // 动作钮照 03：与「工作流 / 工作流参数…」同排（comfy），API 后端另起一排——同一批钮只挂一处，
    // 切后端整批搬过去（事件不丢，含「＋ 新增卡片」）。手动模式不出图（批量栏 .is-manual 只留
    // .confirm-add-manu 直接子）＝「＋ 新增卡片」单独直接挂 batch，不进动作排。
    const comfyActions = el("div", "confirm-actions-row");
    const apiActions = el("div", "confirm-actions-row" + (confirmBackend === "api" ? "" : " is-hidden"));
    const actionBtns = [addManuBtn, all, selectAll, selectNone, abortBtn]; // abortBtn 生成中才显形，靠右
    const moveActions = (host) => { host.append(...actionBtns); };
    if (manualMode) batch.appendChild(addManuBtn);
    else {
      moveActions(confirmBackend === "comfy" ? comfyActions : apiActions);
      wfRow.appendChild(comfyActions);
      batch.appendChild(apiActions);
    }

    addManuBtn.addEventListener("click", () => {
      if (!state.token) { toast("先选择一个项目", true); return; }
      const curEp = currentEpisode();
      if (!curEp) { toast(isManualMode() ? "还没有剧集，先点上方「＋ 新建一集」" : "还没有剧集，请先导入小说", true); return; }
      openManuDialog(curEp.name);
    });

    // 弹「新增卡片」对话框；modalHost 由调用方持有并 removeChild。
    function openManuDialog(epName) {
      // 清掉旧 modal（重入安全）。
      document.querySelectorAll(".confirm-manu-modal").forEach((m) => m.remove());
      const overlay = el("div", "confirm-manu-modal");
      const box = el("div", "confirm-manu-box");
      box.innerHTML = "<strong style='display:block;margin:0 0 14px;font-size:15px;'>新增自定义资产卡</strong>";
      const field = (label, cls) => {
        const row = el("div", "confirm-manu-row");
        row.appendChild(el("label", "confirm-manu-label", label));
        const inp = el("input", "confirm-manu-input " + cls);
        inp.type = "text"; inp.autocomplete = "off";
        row.appendChild(inp);
        return { row, inp };
      };
      const idF = field("ID（必填，例：MANUAL-A1）", "confirm-manu-id");
      const nameF = field("名称", "confirm-manu-name");
      const idInp = idF.inp;
      const nameInp = nameF.inp;
      // 类型标签：下拉复用 ASSET_TYPES 四类（与提示词分组同名），另给「不打标签/其他」。
      const tagRow = el("div", "confirm-manu-row");
      tagRow.appendChild(el("label", "confirm-manu-label", "类型标签（可选）"));
      const tagCombo = comboSelect([
        { value: "", label: "（不打标签）" },
        ...ASSET_TYPES.map((t) => ({ value: t.label, label: t.label })),
        { value: "其他", label: "其他" },
      ]);
      tagCombo.el.classList.add("confirm-manu-tag");
      tagRow.appendChild(tagCombo.el);
      const fileInp = document.createElement("input");
      fileInp.type = "file"; fileInp.accept = "image/*"; fileInp.style.display = "none";
      const chooseBtn = el("button", "btn-ghost confirm-manu-choose", "选择图片文件");
      chooseBtn.type = "button";
      const chosenLabel = el("span", "confirm-manu-chosen", "未选图片（不选仅建空卡）");
      chooseBtn.addEventListener("click", () => fileInp.click());
      const onFileChange = () => {
        const f = fileInp.files?.[0];
        chosenLabel.textContent = f ? f.name : "未选图片（不选仅建空卡）";
      };
      fileInp.addEventListener("change", onFileChange);
      const actionsRow = el("div", "confirm-manu-actions");
      const saveBtn = el("button", "btn-primary confirm-manu-save", "保存");
      saveBtn.type = "button";
      const cancelBtn = el("button", "btn-ghost confirm-manu-cancel", "取消");
      cancelBtn.type = "button";
      actionsRow.append(saveBtn, cancelBtn);
      const fileRow = el("div", "confirm-manu-file-row");
      fileRow.append(chooseBtn, chosenLabel);
      box.append(idF.row, nameF.row, tagRow, fileRow, actionsRow);
      overlay.appendChild(box);
      document.body.appendChild(overlay);
      idInp.focus();
      // 点遮罩 / Esc / 关闭按钮 收框。
      const close = () => {
        overlay.remove();
        fileInp.removeEventListener("change", onFileChange);
        document.removeEventListener("keydown", onKey);
      };
      const onKey = (e) => { if (e.key === "Escape" && !openCombo) close(); }; // 下拉面板展开时 Esc 只关面板
      overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
      document.addEventListener("keydown", onKey);
      cancelBtn.addEventListener("click", close);
      saveBtn.addEventListener("click", async () => {
        const rawId = idInp.value.trim();
        if (!rawId) { toast("ID 不能为空", true); idInp.focus(); return; }
        // 简单清理：只允许 ASCII 字母数字和 -_/ 。
        const id = rawId.replace(/[^A-Za-z0-9\-_\/]/g, "").slice(0, 40);
        if (!id) { toast("ID 含非法字符（仅允许 A-Z a-z 0-9 - _ /）", true); idInp.focus(); return; }
        const name = nameInp.value.trim().slice(0, 100);
        const tag = tagCombo.value; // "" = 不打标签；其余存选项字面值（人物/生物/场景/道具/其他）
        const file = fileInp.files?.[0];
        try {
          await writeManualAsset(epName, id, name, tag, file);
          close();
          loadView(host); // 重渲确认台，新卡出现在末尾。
        } catch (error) {
          toast("新建失败：" + (error?.message || error), true);
        }
      });
    }

    host.appendChild(batch);

    // 列 ComfyUI 在设置里「勾选」的、且是**出图**的工作流（末端是 SaveImage/PreviewImage；
    // 视频合成器等纯视频工作流剔掉）。逐个读+转 API 格式判断，读不到/判不准的也剔掉（保守）。
    let comfyLoaded = false;
    async function loadComfyWorkflows() {
      if (comfyLoaded) return;
      comfyLoaded = true;
      const cfg = IMG.comfyConfig();
      if (!cfg.ready || !cfg.profile) {
        wfNote.textContent = (cfg.missing && cfg.missing[0]) || "ComfyUI 未配置（去「设置 · ComfyUI 设置」填地址并勾选工作流）";
        return;
      }
      wfNote.textContent = "正在筛选出图工作流…";
      try {
        const list = await IMG.comfyImageWorkflows(cfg.profile);
        const checkedCount = IMG.comfyCheckedWorkflows(cfg.profile).length;
        await ensureStoryWfTpls();
        wfCombo.setOptions(wfSelOptions("image", list, confirmComfyWorkflow)); // 模板项置顶（值＝token），失效自动回落清单首项
        const picked = wfCombo.hasOption(confirmComfyWorkflow) ? confirmComfyWorkflow : (list[0]?.path || "");
        wfCombo.value = picked;
        persistConfirmComfyWorkflow(picked);
        wfNote.textContent = list.length
          ? `已勾选 ${checkedCount} 个，其中出图 ${list.length} 个（非出图已隐藏）`
          : (checkedCount ? "勾选的里没有识别出出图工作流（末端没接 SaveImage）" : "这个 ComfyUI 还没勾选工作流（去画布 ComfyUI 设置勾选）");
        imgWfParams.reload();
      } catch (error) {
        wfNote.textContent = "筛出图工作流失败：" + (error?.message || error);
      }
    }
    apiBtn.addEventListener("click", () => {
      confirmBackend = "api";
      persistConfirmBackend();
      apiBtn.classList.add("is-active");
      comfyBtn.classList.remove("is-active");
      wfRow.classList.add("is-hidden");
      wfInfoRow.classList.add("is-hidden");
      apiRow.classList.remove("is-hidden");
      imgParamRow.classList.remove("is-hidden");
      apiActions.classList.remove("is-hidden");
      moveActions(apiActions);
      if (wfModalOwner === "img") wfModal.hidden = true; // 参数弹层跟 comfy 后端走
      if (!apiRow._loaded) loadApiTransits();
    });
    comfyBtn.addEventListener("click", () => {
      confirmBackend = "comfy";
      persistConfirmBackend();
      comfyBtn.classList.add("is-active");
      apiBtn.classList.remove("is-active");
      wfRow.classList.remove("is-hidden");
      wfInfoRow.classList.remove("is-hidden");
      apiRow.classList.add("is-hidden");
      imgParamRow.classList.add("is-hidden");
      apiActions.classList.add("is-hidden");
      moveActions(comfyActions);
      imgWfParams.reload();
      loadComfyWorkflows();
    });
    if (manualMode) { /* 手动模式不出图：后端清单不加载（批量栏已整段隐藏） */ }
    else if (confirmBackend === "comfy") { try { loadComfyWorkflows(); } catch (e) { wfNote.textContent = "读工作流失败：" + (e?.message || e); } }
    else { try { loadApiTransits(); } catch (e) { toast("读图片 API 中转失败：" + (e?.message || e), true); } }

    const grid = el("div", "confirm-grid");
    items.forEach((item) => grid.appendChild(confirmCard(item, { ep, adopted, ratioOf, setGenActive, voiceByItem, host, exportOff })));
    host.appendChild(grid);

    // 全勾 / 全不勾：grid 建好后再绑，作用到**每张**带勾选框的卡（含已采用——之前跳过
    // 已采用卡，用户看到的就是一堆纹丝不动的框＝「没效果」）。置灰样式只给「有正文没采用」
    // 的卡；批量语义不变（「生成已勾缺图」始终数据层排除已采用，勾了也不会重出）。
    const toggleAll = (on) => {
      let n = 0;
      host.querySelectorAll(".confirm-card").forEach((card) => {
        const chk = card.querySelector(".confirm-check");
        if (!chk) return;
        chk.checked = on;
        if (!card.classList.contains("is-adopted")) card.classList.toggle("is-unchecked", !on);
        n++;
      });
      toast(on ? `已全部勾选（${n} 张）` : `已全部取消勾选（${n} 张）`);
    };
    selectAll.addEventListener("click", () => toggleAll(true));
    selectNone.addEventListener("click", () => toggleAll(false));

    // 回显已采用图：readBlob→objectURL，渲染到各卡缩略区。
    items.forEach(async (item) => {
      const file = adopted[item.id];
      if (!file) return;
      try {
        const f = await FS.readBlob(state.token, `剧集/${ep.name}/${ASSETS_DIR}/${file}`);
        const card = grid.querySelector(`.confirm-card[data-img-id="${CSS.escape(item.id)}"]`);
        const wrap = card?.querySelector(".confirm-img");
        if (wrap) {
          wrap.replaceChildren();
          const img = el("img", "confirm-thumb");
          img.src = URL.createObjectURL(f);
          img.dataset.file = file;
          wrap.appendChild(img);
        }
      } catch (_) { /* 读不到就不回显，占位仍是 + */ }
    });

    // 批量「生成全部缺图」：串行跑未采用的有正文条目，共享一个 AbortController。
    all.addEventListener("click", () => runBatch(items, ep, adopted, ratioOf, "missing", setGenActive));
  }

  // 跑一批「生成→存盘→采用」，共享 abort（停止按钮）。kind 仅供 toast 措辞。
  // comfy 后端走 N 路 worker（N=min(任务池机数, 用户并发上限)）；图片 API 后端保持串行（中转限流）。
  async function runBatch(items, ep, adopted, ratioOf, kind, setGenActive) {
    if (!confirmBackendReady()) {
      toast(confirmBackend === "comfy"
        ? "ComfyUI 未就绪（缺已勾选工作流或配置），切到「图片 API」后端或先去 ComfyUI 设置"
        : "图片 API 未就绪，先去「设置 · API设置」", true);
      return;
    }
    // 只跑「勾选」的卡：卡片上的 .confirm-check 打勾才参与；没勾=批量跳过这张。
    // 没勾选框（异常）的放行，避免误伤。kind=missing 还要排除已采用的。
    const targets = items.filter((i) => {
      if (!i.body || (kind === "missing" && adopted[i.id])) return false;
      // 手动卡片不走 AI 生成路径，排除在批量之外。
      if (i.isManual) return false;
      const card = document.querySelector(`.confirm-card[data-img-id="${CSS.escape(i.id)}"]`);
      const chk = card?.querySelector(".confirm-check");
      return chk ? chk.checked : true;
    });
    if (!targets.length) { toast("没有勾选要生成的条目（在卡上打勾）"); return; }
    confirmAbort = new AbortController();
    setGenActive(true);
    let ok = 0; let fail = 0;
    const par = confirmBackend === "comfy" ? Math.max(1, Math.min(comfyPoolSize(), comfyConcurrency)) : 1;
    const queue = targets.slice();
    const worker = async () => {
      while (queue.length) {
        if (confirmAbort.signal.aborted) return;
        const item = queue.shift();
        const card = document.querySelector(`.confirm-card[data-img-id="${CSS.escape(item.id)}"]`);
        const genBtn = card?.querySelector(".confirm-gen");
        const setStatus = (txt, cls) => {
          if (!card) return;
          const s = card.querySelector(".confirm-status");
          if (s) s.textContent = txt;
          card.classList.remove("is-adopted", "is-generating", "is-failed");
          if (cls) card.classList.add(cls);
        };
        if (genBtn) genBtn.disabled = true;
        setStatus("生成中…", "is-generating");
        const prog = imageProgress(card);
        prog.start();
        try {
          const blob = await generateOne(item, { ep, ratioOf }, confirmAbort.signal);
          const name = await saveAssetBlob(ep, item.id, blob, blob.type || "image/png");
          adopted[item.id] = name;
          card.classList.remove("is-generating");
          card.classList.add("is-adopted");
          setStatus("已采用", "is-adopted");
          adoptIntoCard(card, item.id, name);
          ok += 1;
          prog.stop(true);
        } catch (error) {
          card?.classList.remove("is-generating");
          prog.stop(false);
          const stopped = String(error?.message || "").startsWith("已停止");
          if (!stopped) {
            card?.classList.add("is-failed");
            setStatus("生成失败", "is-failed");
            fail += 1;
          }
          if (stopped) return;
        } finally {
          if (genBtn) genBtn.disabled = false;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(par, queue.length) }, worker));
    setGenActive(false);
    confirmAbort = null;
    toast(`已采用 ${ok} 张${fail ? `，${fail} 失败` : ""}${par > 1 ? `（${par} 路并发）` : ""}`);
  }

  // 画布语音配置里「启用中」那张卡的 voiceName（只读 localStorage，不加载 voice-api-patch.js——
  // 它整份是画布 DOM 劫持；story 的既有模式就是直接读画布键，见 story-video.js 头注释）。
  function canvasActiveVoiceName() {
    let store = null;
    try { store = JSON.parse(localStorage.getItem("manshiguang:canvas-voice-api-profiles") || "null"); } catch (_) { store = null; }
    const profiles = Array.isArray(store?.profiles) ? store.profiles : [];
    const p = profiles.find((x) => x && x.id === store.activeId) || profiles[0];
    return String(p?.voiceName || "").trim();
  }

  // 人物音色绑定弹层（样式整套复用 .confirm-manu-*）。音频与 voice_id 都可留空＝不绑。
  // 选中的音频文件先只记在内存，点「保存」才落盘——取消不该在 voices/ 留垃圾文件。
  // bind＝confirmCard 已解析的 voiceByItem[id]（含 voices/ 现扫兜底），初值要跟徽章一致，
  // 不能只读 sidecar 缓存（手放文件没写 sidecar 行时，缓存里是空、徽章却有）。
  // 确认台「编辑」弹框：就地改该条可复制提示词正文，保存写回 资产生图提示词.md
  // （replacePromptCopyBody 只替换本条 `### 可复制提示词` 段），不再跳转提示词 tab 重建整面板。
  // 反推：读该卡已采用图 → vision 模型对照【左栏正文 srcTa】修正 → 结果填到【右栏 outTa】供对照。
  // 绝不直接写盘、也不自动覆盖左栏：反推可能跑偏（改掉特意写的锁面），须人工「采用到左侧」再保存。
  // 运行中 ctrl 记在 activeReverseCtrl，关闭弹框即中止。
  let activeReverseCtrl = null;
  async function runPromptReverse(epName, item, fileName, btn, srcTa, outTa) {
    if (!fileName) { toast("这张卡还没有已采用图片，先「生成」或「上传并采用」再反推", true); return; }
    if (!GEN) { toast("生成层未加载", true); return; }
    if (activeReverseCtrl) return; // 已在反推中，忽略重复点击
    const info = GEN.previewConfig();
    if (!info.ready) { toast("文本 API 未就绪：" + (info.missing[0] || "") + "（反推要用支持视觉的文本模型）", true); return; }
    const oldText = btn.textContent;
    btn.disabled = true; btn.textContent = "反推中…";
    const ctrl = new AbortController();
    activeReverseCtrl = ctrl;
    try {
      const file = await FS.readBlob(state.token, `剧集/${epName}/${ASSETS_DIR}/${fileName}`);
      const dataUrl = await GEN.downscaleToDataUrl(file);
      if (!dataUrl) throw new Error("图片转 dataURL 失败");
      const t = classifyAssetItem(item);
      const tpl = GEN.templateById(t ? t.template : "builtin-image-prompt");
      if (!tpl) throw new Error("该类型骨架模板缺失");
      const user = "图片是该条资产最终成品的实拍画面。请对照图片，逐项修正下面提示词正文中与画面不符的描述，得到一份与图片一致的成稿。\n"
        + "要求：保持原文的段落结构、视图版式、语言档位与中英对照格式（如原文有）、锁面措辞格式；只改与图片不一致的内容，不扩写、不删段、不改变风格要求。\n"
        + "直接输出修正后的完整正文，不要任何解释或前后缀。\n\n【当前提示词正文】\n"
        + ((srcTa.value || "").trim() || "（正文为空，请按图片从头写一份）");
      const result = await GEN.generate({ system: tpl.content, user, maxTokens: 8192, images: [dataUrl], signal: ctrl.signal });
      outTa.value = result.content;
      outTa.dispatchEvent(new Event("input")); // 触发右栏 input 监听→启用「采用到左侧」
      toast(`已按图片反推 ${item.id} 的正文到右栏，对照后点「采用到左侧」再保存`);
    } catch (error) {
      if (error?.name !== "AbortError") toast("反推失败：" + (error?.message || error), true);
    } finally {
      btn.disabled = false; btn.textContent = oldText;
      activeReverseCtrl = null;
    }
  }
  // 编辑弹框：左＝当前正文（唯一保存源，可手改），右＝按图反推结果（只读对照）。
  // 反推满意后点「采用到左侧」搬过去，再保存——防止跑偏结果被误存。
  function openPromptEditDialog(epName, item, fileName, reload) {
    document.querySelectorAll(".confirm-pedit-modal").forEach((m) => m.remove());
    const overlay = el("div", "confirm-pedit-modal confirm-manu-modal");
    // 写回后只刷卡面（缺正文↔待出图、生成按钮、勾选），不 loadView 整板：重渲会连别的
    // 正在生成的卡一起重建（同 03 弹窗那条坑）。reload 仅作兜底（卡不在页上时）。
    const syncCard = () => {
      const body = ta.value.trimEnd();
      const parts = RENDER.splitBilingualBody(body);
      item.body = body;
      item.bilingual = parts.bilingual;
      item.bodyEn = parts.bilingual ? parts.en : body;
      item.bodyZh = parts.bilingual ? parts.zh : "";
      const card = document.querySelector(`.confirm-card[data-img-id="${CSS.escape(item.id)}"]`);
      if (card?._syncState) card._syncState(); else reload();
    };
    // 基线＝开框时的落盘内容；框内与基线不一致＝dirty，关框补写一次
    // （粘贴完直接关框也要落盘，否则卡面永远「缺正文」）。
    let syncedBody = item.body || "";
    const markSynced = () => { syncedBody = ta.value.trimEnd(); };
    const writeBack = async () => {
      const rel = `剧集/${epName}/资产生图提示词.md`;
      const fresh = await FS.readText(state.token, rel);
      await FS.writeText(state.token, rel, RENDER.replacePromptCopyBody(fresh.text, item.id, ta.value.trimEnd()));
      markSynced();
      syncCard();
    };
    const box = el("div", "confirm-manu-box");
    const title = el("strong");
    title.style.cssText = "display:block;margin:0 0 10px;font-size:15px;";
    title.textContent = `编辑提示词正文 · ${item.id}${item.name ? `（${item.name}）` : ""}`;
    box.appendChild(title);

    const cols = el("div", "pedit-cols");
    const leftWrap = el("div", "pedit-col");
    leftWrap.appendChild(el("label", "confirm-manu-label", "当前正文（保存就用这份）"));
    const ta = document.createElement("textarea");
    ta.className = "pi-textarea confirm-pedit-ta";
    ta.rows = 18;
    ta.value = item.body || "";
    ta.placeholder = "可复制提示词正文（一行一段，保存时自动按 `> ` 引用行格式写回）";
    leftWrap.appendChild(ta);
    cols.appendChild(leftWrap);

    const rightWrap = el("div", "pedit-col");
    const rightLabel = el("label", "confirm-manu-label", "按图反推（对照用，不直接保存）");
    rightWrap.appendChild(rightLabel);
    const taR = document.createElement("textarea");
    taR.className = "pi-textarea confirm-pedit-ta";
    taR.rows = 18;
    taR.readOnly = true;
    taR.placeholder = fileName ? "点「按图反推」后结果显示在这里" : "该卡还没有已采用图片，无法反推";
    rightWrap.appendChild(taR);
    cols.appendChild(rightWrap);
    box.appendChild(cols);

    const hint = el("div", "task-hint", "写回只替换本条在 资产生图提示词.md 的「### 可复制提示词」段，其它条目不动；关框即自动保存。中英结合时出图只用英文段。反推结果需点「采用到左侧」才会进入保存内容。");
    box.appendChild(hint);

    const actionsRow = el("div", "confirm-manu-actions");
    const saveBtn = el("button", "btn-primary confirm-pedit-save", "保存");
    saveBtn.type = "button";
    // 关框＝落盘（与 03 弹窗同契约），按钮不再叫「取消」免得误导「放弃修改」。
    const cancelBtn = el("button", "btn-ghost confirm-manu-cancel", "关闭");
    cancelBtn.type = "button";
    actionsRow.append(saveBtn, cancelBtn);
    if (fileName) {
      const revBtn = el("button", "btn-ghost confirm-pedit-reverse", "按图反推");
      revBtn.type = "button";
      revBtn.title = "读本卡已采用图片，让支持视觉的文本模型对照左栏正文修正（保持格式，只改不符处）；结果填到右栏，审后点「采用到左侧」";
      actionsRow.insertBefore(revBtn, saveBtn);
      revBtn.addEventListener("click", () => runPromptReverse(epName, item, fileName, revBtn, ta, taR));
      const useBtn = el("button", "btn-ghost confirm-pedit-use", "采用到左侧");
      useBtn.type = "button";
      useBtn.title = "把右栏反推结果覆盖到左栏（之后点保存才写盘）";
      useBtn.disabled = true;
      actionsRow.insertBefore(useBtn, saveBtn);
      taR.addEventListener("input", () => { useBtn.disabled = !taR.value.trim(); });
      useBtn.addEventListener("click", () => {
        if (!taR.value.trim()) return;
        ta.value = taR.value;
        toast("已采用反推结果到左栏，确认后点保存");
      });
    }
    box.appendChild(actionsRow);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    ta.focus();

    const close = () => {
      if (activeReverseCtrl) { activeReverseCtrl.abort(); activeReverseCtrl = null; } // 关框＝中止进行中的反推
      // 关框时框内与最近一次落盘基线不一致 → 补写回一次：粘贴完直接关框也落盘，
      // 旧版只有点「保存」才写盘，卡面停在「缺正文」（同 03 弹窗那条坑）。
      if (ta.value.trimEnd() !== syncedBody) {
        writeBack()
          .then(() => toast(`已自动保存 ${item.id} 的提示词正文`))
          .catch((error) => toast("关框自动保存失败：" + (error?.message || error), true));
      }
      overlay.remove();
      document.removeEventListener("keydown", onKey);
    };
    const onKey = (e) => { if (e.key === "Escape") close(); };
    overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
    document.addEventListener("keydown", onKey);
    cancelBtn.addEventListener("click", close);

    saveBtn.addEventListener("click", async () => {
      saveBtn.disabled = true;
      try {
        await writeBack(); // markSynced 后 close 不再重复写盘；syncCard 就地刷卡面，不整板重渲
        toast(`已保存 ${item.id} 的提示词正文`);
        close();
      } catch (error) {
        toast("保存失败：" + (error?.message || error), true);
        saveBtn.disabled = false;
      }
    });
  }

  function openVoiceDialog(epName, item, badgeEl, bind) {
    document.querySelectorAll(".confirm-voice-modal").forEach((m) => m.remove());
    const overlay = el("div", "confirm-voice-modal confirm-manu-modal");
    const box = el("div", "confirm-manu-box");
    const title = el("strong", null);
    title.style.cssText = "display:block;margin:0 0 14px;font-size:15px;";
    title.textContent = `人物音色绑定 · ${item.id}${item.name ? `（${item.name}）` : ""}`;
    box.appendChild(title);

    const row = (label) => {
      const r = el("div", "confirm-manu-row");
      r.appendChild(el("label", "confirm-manu-label", label));
      return r;
    };

    // ① 参考音频
    const audioRow = row("参考音频（03 ComfyUI 出片喂进工作流音频槽）");
    const audioState = el("span", "confirm-manu-chosen");
    let audioFile = (bind && bind.audioFile) || "";
    let pendingAudio = null; // {file, ext}
    const renderAudioState = () => {
      audioState.textContent = pendingAudio
        ? `待保存：${pendingAudio.file.name}`
        : audioFile ? `当前：${audioFile}` : "未绑定";
    };
    renderAudioState();
    const audioInp = document.createElement("input");
    audioInp.type = "file"; audioInp.accept = "audio/*"; audioInp.style.display = "none";
    const pickBtn = el("button", "btn-ghost confirm-manu-choose", "选择音频文件");
    pickBtn.type = "button";
    pickBtn.addEventListener("click", () => audioInp.click());
    audioInp.addEventListener("change", () => {
      const f = audioInp.files && audioInp.files[0];
      if (!f) { pendingAudio = null; renderAudioState(); return; }
      const ext = voiceExtOf(f);
      if (!VOICE_EXT_RE.test(`x.${ext}`)) { toast(`音频格式不支持：${ext || "未知"}（支持 mp3/wav/ogg/m4a/aac/flac/opus）`, true); audioInp.value = ""; return; }
      pendingAudio = { file: f, ext };
      renderAudioState();
      audioInp.value = ""; // 用完即清，同图那条坑（选同名文件二次不触发 change）
    });
    const delAudioBtn = el("button", "btn-ghost btn-danger confirm-voice-del-audio", "删除全部音频");
    delAudioBtn.type = "button";
    delAudioBtn.title = "删掉本集 voices/ 里该人物的全部音频版本（真删、不可恢复），并清掉绑定里的文件名。";
    delAudioBtn.addEventListener("click", async () => {
      if (!window.confirm(`删除 ${item.id} 在本集 voices/ 的全部音频文件？该操作不可恢复。`)) return;
      try {
        const n = await removeVoices(epName, item.id);
        audioFile = ""; pendingAudio = null; renderAudioState();
        toast(n ? `已删除 ${n} 个音频文件` : "该人物在 voices/ 里没有音频文件");
      } catch (error) { toast("删除失败：" + (error?.message || error), true); }
    });
    const audioWrap = el("div", "confirm-manu-file-row");
    audioWrap.append(pickBtn, audioState, delAudioBtn);
    audioRow.appendChild(audioWrap);
    box.appendChild(audioRow);

    // ② voice_id
    const vidRow = row("TTS voice_id（配音备注，暂不参与生成）");
    const vidInp = el("input", "confirm-manu-input confirm-voice-id");
    vidInp.type = "text"; vidInp.autocomplete = "off";
    vidInp.placeholder = "例如 male-qn-qingse";
    vidInp.value = (bind && bind.voiceId) || "";
    const fillBtn = el("button", "btn-ghost confirm-voice-fill", "取画布语音配置");
    fillBtn.type = "button";
    fillBtn.title = "读画布「语音API来源设置」里启用中那张卡的音色名（只读配置，不改画布设置）。";
    fillBtn.addEventListener("click", () => {
      const v = canvasActiveVoiceName();
      if (!v) { toast("画布语音配置里没填音色名（先到 设置 · 语音API来源设置 配一张卡）", true); return; }
      vidInp.value = v;
    });
    const vidWrap = el("div", "confirm-manu-file-row");
    vidWrap.append(vidInp, fillBtn);
    vidRow.appendChild(vidWrap);
    box.appendChild(vidRow);

    const hint = el("div", "task-hint", "音频与 voice_id 可只填一个，都不填＝该人物不绑音色。视频 API 后端没有音频入参位，音色只在 ComfyUI 出片时生效。");
    hint.style.marginTop = "2px";
    box.appendChild(hint);

    const actionsRow = el("div", "confirm-manu-actions");
    const saveBtn = el("button", "btn-primary confirm-voice-save", "保存");
    saveBtn.type = "button";
    const cancelBtn = el("button", "btn-ghost confirm-manu-cancel", "取消");
    cancelBtn.type = "button";
    actionsRow.append(saveBtn, cancelBtn);
    box.appendChild(actionsRow);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    vidInp.focus();

    const close = () => { overlay.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = (e) => { if (e.key === "Escape") close(); };
    overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
    document.addEventListener("keydown", onKey);
    cancelBtn.addEventListener("click", close);

    saveBtn.addEventListener("click", async () => {
      saveBtn.disabled = true;
      try {
        let nextAudio = audioFile;
        if (pendingAudio) nextAudio = await saveVoiceBlob(epName, item.id, pendingAudio.file);
        const map = await setVoiceBind(epName, item.id, { voiceId: vidInp.value, audioFile: nextAudio });
        voiceBindsCache[epName] = map;
        if (badgeEl) {
          const rec = map[item.id] || {};
          badgeEl.textContent = rec.audioFile ? `🎵 ${rec.audioFile}` : rec.voiceId ? `🎙 ${rec.voiceId}` : "";
          badgeEl.hidden = !badgeEl.textContent;
          badgeEl.title = rec.audioFile ? `已绑参考音色：${rec.audioFile}（03 ComfyUI 出片喂进工作流音频槽）`
            : rec.voiceId ? `voice_id ${rec.voiceId}（配音备注，暂不参与生成）` : "";
        }
        close();
        toast(nextAudio && nextAudio !== audioFile ? `已保存，音频落盘 voices/${nextAudio}` : "音色绑定已保存");
      } catch (error) {
        toast("保存失败：" + (error?.message || error), true);
        saveBtn.disabled = false;
      }
    });
  }

  // 单卡：占位图 + ID/名 + 状态 + 操作（生成 / 上传并采用 / 编辑）。
  function confirmCard(item, ctx) {
    const { ep, adopted, ratioOf, setGenActive, voiceByItem, host, exportOff } = ctx;
    const isChar = classifyAssetItem(item)?.id === "char";
    const exportDisabled = !!exportOff && exportOff.has(item.id);
    const card = el("div", "confirm-card" + (item.isManual ? " is-manual" : "") + (adopted[item.id] ? " is-adopted" : "") + (exportDisabled ? " is-export-off" : ""));
    card.dataset.imgId = item.id;

    const imgWrapOuter = el("div", "confirm-img-wrap");
    const imgWrap = el("div", "confirm-img");
    // 缩略框比例跟该条目确认过的视图档走（查不到退 16:9，不裁边）。
    const ratio = String((ratioOf ? ratioOf(item) : "") || "16:9").replace(":", " / ");
    imgWrap.style.aspectRatio = ratio;
    if (adopted[item.id]) imgWrap.appendChild(el("img", "confirm-thumb"));
    else imgWrap.appendChild(el("span", "confirm-plus", "+"));
    // 进度浮层挂外层（adoptIntoCard 清 .confirm-img 重填图时不被抹掉），复用出片同款样式。
    const iprog = el("div", "video-progress");
    iprog.append(el("div", "vp-track", '<div class="vp-fill"></div>'), el("span", "vp-txt", "0%"));
    imgWrapOuter.append(imgWrap, iprog);
    card.appendChild(imgWrapOuter);

    const meta = el("div", "confirm-meta");
    // 批量勾选：勾上=参与「生成已勾缺图」，不勾=批量跳过这张。默认给「有正文且没采用」打勾。
    // 手动卡（isManual）不参与批量生成，隐藏复选框；手动模式项目整板不出图（noGen），
    // 但条目卡仍是 资产生图提示词.md 的 IMG 项——编辑/删除语义照旧，别混进 isManu。
    const isManu = !!item.isManual;
    const noGen = isManu || isManualMode();
    let check = null;
    if (!noGen) {
      check = el("input", "confirm-check");
      check.type = "checkbox";
      check.checked = !!item.body && !adopted[item.id];
      check.title = "勾选=参与批量生成（生成已勾缺图）；不勾就批量跳过这张。单张「生成」按钮不受影响。";
      meta.appendChild(check);
    }
    meta.appendChild(el("span", "ai-id", escapeHtml(item.id)));
    // 类型标签徽章：手动卡恒显「手动」角标（有自定义 tag 则「手动 · tag」），自动卡显示所属类型段标题。
    if (isManu) {
      meta.appendChild(el("span", "confirm-tag confirm-tag-manual", escapeHtml(item.tag ? "手动 · " + item.tag : "手动")));
    } else {
      const t = classifyAssetItem(item);
      if (t) meta.appendChild(el("span", "confirm-tag", escapeHtml(t.heading || t.label)));
    }
    meta.appendChild(el("span", "ai-name", escapeHtml(item.name || "")));
    meta.appendChild(el("span", "confirm-status", adopted[item.id] ? "已采用"
      : isManualMode() ? (item.body ? "待上传图" : "缺提示词") : item.body ? "待出图" : "缺正文"));
    // 「已禁用出片」徽标：常建、hidden 控显——切换时就地翻转,不重渲整板。
    const exportBadge = el("span", "confirm-tag confirm-tag-export", "已禁用出片");
    exportBadge.title = "该资产已禁用出片：不进「03 出片」的参考图/挂图（不影响本卡在 02 的出图）。点「启用出片」恢复。";
    exportBadge.hidden = !exportDisabled;
    meta.appendChild(exportBadge);
    // 人物卡音色徽章（textContent：文件名/voice_id 来自磁盘/用户＝不可信）。非人物卡不显。
    let voiceBadge = null;
    if (isChar) {
      voiceBadge = el("span", "confirm-voice-badge");
      const vb = (voiceByItem || {})[item.id];
      voiceBadge.textContent = vb?.audioFile ? `🎵 ${vb.audioFile}` : vb?.voiceId ? `🎙 ${vb.voiceId}` : "";
      voiceBadge.hidden = !voiceBadge.textContent;
      if (vb?.audioFile) voiceBadge.title = `已绑参考音色：${vb.audioFile}（03 ComfyUI 出片喂进工作流音频槽）`;
      else if (vb?.voiceId) voiceBadge.title = `voice_id ${vb.voiceId}（配音备注，暂不参与生成）`;
      meta.appendChild(voiceBadge);
    }
    card.appendChild(meta);
    // is-unchecked 只在「有正文、没采用、且没勾」时置灰（已采用/缺正文的卡不灰）。
    // let：删掉已生成图后卡片重新可参与批量，skippable 要跟着变。
    let skippable = !isManu && !!item.body && !adopted[item.id];
    if (check) {
      check.addEventListener("change", () => { if (skippable) card.classList.toggle("is-unchecked", !check.checked); });
      if (skippable && !check.checked) card.classList.add("is-unchecked");
    }

    const actions = el("div", "confirm-actions");
    const genBtn = el("button", "btn-primary confirm-gen", "生成");
    genBtn.type = "button";
    if (noGen) { genBtn.style.display = "none"; } // 手动卡/手动模式项目：不出图，图靠「上传并采用」
    else if (!item.body) { genBtn.disabled = true; genBtn.textContent = "缺正文"; genBtn.title = "该条没有可复制提示词正文，去资产生成卡「生图提示词」模式补一条"; }
    const upBtn = el("button", "btn-ghost confirm-upload", "上传并采用");
    upBtn.type = "button";
    upBtn.title = "不想让 AI 生成？选一张本地图直接采用为该资产";
    const prevBtn = el("button", "btn-ghost confirm-preview", "预览");
    prevBtn.type = "button";
    prevBtn.title = "看这张大图";
    const delBtn = el("button", "btn-ghost btn-danger confirm-del", "删除");
    delBtn.type = "button";
    delBtn.title = isManu
      ? "彻底删除这张手动卡：删 手动资产.md 里的记录 + 删该 ID 全部图片文件，不可恢复。"
      : "删掉本条已生成/采用的图片文件（本集 assets/ 里该 ID 的全部版本），卡片回到「待出图」可重新生成。提示词正文保留，不动 资产生图提示词.md。";
    actions.appendChild(genBtn);
    actions.appendChild(upBtn);
    actions.appendChild(prevBtn);
    let editBtn = null;
    if (!isManu) {
      // 编辑＝弹框改正文；有已采用图时框内含「按图反推」（不再单列卡上按钮）。
      editBtn = el("button", "btn-ghost confirm-edit", "编辑");
      editBtn.type = "button";
      actions.appendChild(editBtn);
    }
    // 音色按钮：只给人物卡（IMG-CHAR/LOOK，手动卡判不出＝不显）。
    if (isChar) {
      const voiceBtn = el("button", "btn-ghost confirm-voice", "音色");
      voiceBtn.type = "button";
      voiceBtn.title = "绑定该人物的参考音色：上传音频文件（03 ComfyUI 出片喂进工作流音频槽）或填 TTS voice_id（配音备注，暂不参与生成）。不绑则出片不带音色。";
      voiceBtn.addEventListener("click", (ev) => {
        ev.preventDefault(); ev.stopPropagation();
        if (!state.token) { toast("先选择一个项目", true); return; }
        openVoiceDialog(ep.name, item, voiceBadge, (voiceByItem || {})[item.id]);
      });
      actions.appendChild(voiceBtn);
    }
    // 「禁用出片」开关：另一张表 禁用出片.md，只作用 03 出片；与生图提示词禁用无关、不影响本卡出图。
    // reload(off)＝就地翻转卡置灰+徽标（按钮自身由 assetToggleBtn 同步），不 loadView 整板重渲（重渲＝闪烁）。
    if (exportOff) actions.appendChild(assetToggleBtn(ep.name, item, exportOff, (off) => {
      card.classList.toggle("is-export-off", off);
      exportBadge.hidden = !off;
    }, "export"));
    actions.appendChild(delBtn);
    // 逐卡「存后删除原文件」（同 03 卡）：图存进项目后删 ComfyUI 输出原件；改了就记覆写，回到默认即删覆写。
    // 不出图的卡（手动卡/手动模式项目）无原件可删＝不挂。
    if (!noGen) {
      const toLabel = el("label", "video-takeover-box");
      const toChk = el("input", "video-takeover"); toChk.type = "checkbox"; toChk.checked = takeoverOnForImage(item.id);
      toChk.addEventListener("change", () => {
        if (toChk.checked === comfyTakeoverImage) delete imgTakeover[item.id];
        else imgTakeover[item.id] = toChk.checked ? 1 : 0;
        persistImgTakeover();
      });
      toLabel.append(toChk, el("span", "video-takeover-name", "存后删除原文件"), el("span", "video-takeover-hint", "（删 ComfyUI 原件）"));
      toLabel.title = "开：本图成功存进项目后，直接删除 ComfyUI 输出目录里的原文件（项目已存一份，不再留双份；删除不可还原）。关：两边都留。";
      actions.appendChild(toLabel);
    }
    card.appendChild(actions);
    // 点缩略图也可开预览（没图时提示）。
    imgWrap.addEventListener("click", () => previewCardImage(card, item));

    const setStatus = (txt, cls) => {
      const s = card.querySelector(".confirm-status");
      s.textContent = txt;
      card.classList.remove("is-adopted", "is-generating", "is-failed");
      if (cls) card.classList.add(cls);
    };

    // 编辑弹框写回后就地刷卡面（缺正文↔待出图、生成按钮、勾选态）：不 loadView 整板重渲，
    // 重渲会连别的正在生成的卡一起重建（同 03 弹窗那条坑）。
    let hadBody = !!item.body;
    const syncState = () => {
      const has = !!String(item.body || "").trim();
      if (!adopted[item.id]) {
        setStatus(isManualMode() ? (has ? "待上传图" : "缺提示词") : has ? "待出图" : "缺正文", "");
      }
      if (!noGen) {
        genBtn.disabled = !has;
        genBtn.textContent = has ? "生成" : "缺正文";
        if (!has) genBtn.title = "该条没有可复制提示词正文，点「编辑」粘一段（关框即自动保存）";
        // 只在「缺正文→有正文」时补勾（新条目该参与批量）；已有正文的微调不碰勾选（尊重用户取消）。
        skippable = has && !adopted[item.id];
        if (skippable && !hadBody) check.checked = true;
        card.classList.toggle("is-unchecked", skippable && !check.checked);
      }
      hadBody = has;
    };
    card._syncState = syncState;

    // 上传并采用：手选本地图。
    const upInput = document.createElement("input");
    upInput.type = "file";
    upInput.accept = "image/*";
    upInput.style.display = "none";
    card.appendChild(upInput);
    upBtn.addEventListener("click", () => upInput.click());
    upInput.addEventListener("change", async () => {
      const file = upInput.files?.[0];
      if (!file) return;
      const name = await saveAssetBlob(ep, item.id, file, file.type || "image/png");
      if (name) { setStatus("已采用", "is-adopted"); card.classList.add("is-adopted"); adoptIntoCard(card, item.id, name); }
      upInput.value = "";
    });

    // 预览：看这张大图（还没图时提示先出图/上传）。
    prevBtn.addEventListener("click", () => previewCardImage(card, item));

    // 编辑：弹框就地改提示词正文（手动卡无此按钮）；有已采用图时框内可「按图反推」。
    // 旧版跳「生图提示词」tab 走 renderDesk，会连上方正在生成的卡一起重建（同切 tab 那个坑），已废。
    if (editBtn) editBtn.addEventListener("click", () => openPromptEditDialog(ep.name, item, adopted[item.id], () => loadView(host)));

    // 删除：真删本条已生成/采用的图（assets/ 里 `<id>[-N].*` 全部版本，只留最新也会
    // 被 latestAdopted 采用回去，所以全删），卡片回到「待出图」。不动 资产生图提示词.md
    // 的提示词正文（用户口径：只删图，条目保留可重新生成）。
    delBtn.addEventListener("click", async () => {
      // 手动卡：彻底移除（记录 + 图），删完重渲确认台。
      if (isManu) {
        if (!window.confirm(`删除手动卡 ${item.id}？\n将移除 手动资产.md 里的记录并删除其全部图片文件，不可恢复。`)) return;
        delBtn.disabled = true;
        try {
          await removeManualAsset(ep.name, item.id);
          const removed = await removeAssetImages(ep.name, item.id);
          toast(`已删除手动卡 ${item.id}（图 ${removed} 个）`);
          loadView(host);
        } catch (error) {
          toast("删除失败：" + (error?.message || error), true);
          delBtn.disabled = false;
        }
        return;
      }
      const names = await listAssetImages(ep.name, item.id);
      if (!names.length) { toast(`${item.id} 没有已生成的图可删`); return; }
      if (!window.confirm(`删除 ${item.id} 已生成的图（${names.length} 个文件）？\n磁盘真删、不可恢复；提示词正文保留，可重新生成。`)) return;
      delBtn.disabled = true;
      try {
        await removeAssetImages(ep.name, item.id);
        delete adopted[item.id];
        const img = card.querySelector(".confirm-img img");
        if (img && String(img.src).startsWith("blob:")) URL.revokeObjectURL(img.src);
        card.querySelector(".confirm-img").replaceChildren(el("span", "confirm-plus", "+"));
        card.classList.remove("is-adopted", "is-failed");
        setStatus(item.body ? "待出图" : "缺正文", "");
        skippable = !!item.body;
        if (skippable) { check.checked = true; card.classList.remove("is-unchecked"); }
        toast(`已删除 ${item.id} 的 ${names.length} 个图文件`);
      } catch (error) {
        toast("删除失败：" + (error?.message || error), true);
      } finally {
        delBtn.disabled = false;
      }
    });

    // 生成（单张；可被顶部「停止」中止：controller 记在 card._genAbort）。按当前后端（图片 API / ComfyUI）。
    genBtn.addEventListener("click", async () => {
      if (!item.body) return;
      if (!confirmBackendReady()) {
        setStatus(confirmBackend === "comfy" ? "缺 ComfyUI" : "缺图片 API", "is-failed");
        toast(confirmBackend === "comfy" ? "ComfyUI 未就绪：选工作流或切「图片 API」" : "图片 API 未就绪，先去「设置 · API设置」", true);
        return;
      }
      const ctrl = new AbortController();
      card._genAbort = ctrl;
      genBtn.disabled = true;
      setStatus("生成中…", "is-generating");
      setGenActive(true);
      const prog = imageProgress(card);
      prog.start();
      try {
        const blob = await generateOne(item, { ep, ratioOf }, ctrl.signal);
        const name = await saveAssetBlob(ep, item.id, blob, blob.type || "image/png");
        card.classList.remove("is-generating");
        card.classList.add("is-adopted");
        setStatus("已采用", "is-adopted");
        adoptIntoCard(card, item.id, name);
        prog.stop(true);
        toast(`已生成并采用 ${item.id}`);
      } catch (error) {
        card.classList.remove("is-generating");
        prog.stop(false);
        const stopped = String(error?.message || "").startsWith("已停止");
        card.classList.add(stopped ? "" : "is-failed");
        setStatus(stopped ? "已停止" : "生成失败", stopped ? "is-adopted" : "is-failed");
        if (!stopped) toast("生成失败：" + (error?.message || error), true);
      } finally {
        genBtn.disabled = false;
        card._genAbort = null;
        setGenActive(false);
      }
    });

    return card;
  }

  // 全屏预览一张图（点遮罩 / Esc / 右上 × 关闭）。src 是 objectURL 或 dataURL。
  // 用模块级 previewOverlay 记当前弹层，避免「调用 close 时局部 const 还在暂时性死区」的 TDZ 报错。
  let previewOverlay = null;
  function closeImagePreview() {
    if (!previewOverlay) return;
    const overlay = previewOverlay;
    previewOverlay = null;
    overlay._onKey && document.removeEventListener("keydown", overlay._onKey);
    if (overlay._objUrl) { URL.revokeObjectURL(overlay._objUrl); overlay._objUrl = ""; }
    overlay.remove();
  }
  function openImagePreview(src, title) {
    closeImagePreview();
    const overlay = el("div", "confirm-preview-overlay");
    const close = el("button", "btn-ghost confirm-preview-close", "✕ 关闭");
    close.type = "button";
    const img = el("img", "confirm-preview-img");
    img.src = src;
    if (title) { const cap = el("div", "confirm-preview-cap", escapeHtml(title)); overlay.appendChild(cap); }
    overlay.appendChild(img);
    overlay.appendChild(close);
    const onKey = (e) => { if (e.key === "Escape") closeImagePreview(); };
    overlay._onKey = onKey;
    document.addEventListener("keydown", onKey);
    const onClose = () => closeImagePreview();
    overlay.addEventListener("click", (e) => { if (e.target === overlay) onClose(); });
    close.addEventListener("click", onClose);
    if (/^blob:/.test(src)) overlay._objUrl = src; // dataURL 无需 revoke
    previewOverlay = overlay;
    document.body.appendChild(overlay);
  }

  // 卡片「预览」按钮：看当前缩略图大图。没有图（还没生成/采用）时读不到就提示。
  function previewCardImage(card, item) {
    const img = card.querySelector(".confirm-img img");
    if (img && img.src) {
      openImagePreview(img.src, `${item.id} · ${item.name || ""}`);
      return;
    }
    toast("这张还没有图，先「生成」或「上传并采用」再预览", true);
  }

  // 把某条最新采用图渲进卡片缩略区（读回 Blob→objectURL）。
  function adoptIntoCard(card, imgId, fileName) {
    const ep = currentEpisode();
    if (!ep) return;
    FS.readBlob(state.token, `剧集/${ep.name}/${ASSETS_DIR}/${fileName}`)
      .then((f) => {
        const wrap = card.querySelector(".confirm-img");
        wrap.replaceChildren();
        const img = el("img", "confirm-thumb");
        img.src = URL.createObjectURL(f);
        img.dataset.file = fileName;
        wrap.appendChild(img);
      })
      .catch(() => {});
  }

  // 存 Blob 到 剧集/<EP>/assets/，返回落盘文件名（nextAssetName 去重）。
  // ComfyUI 生成的（blob.comfySource，手动上传没有该字段）落盘成功后删除输出目录原件，防双份。
  async function saveAssetBlob(ep, imgId, blob, mime) {
    const name = await nextAssetName(ep.name, imgId);
    await FS.writeBinary(state.token, `剧集/${ep.name}/${ASSETS_DIR}/${name}`, blob, mime);
    if (blob.comfySource && takeoverOnForImage(imgId)) takeOverComfySource(blob.comfySource);
    return name;
  }

  /* ===== 03 出片：把每个 H3-UNIT 出成视频（数据源=H3分镜.md 单元） ===== */
  // 出片走 __MS_STORY_VIDEO__（画布同款视频 API 提交→轮询 + ComfyUI 视频工作流 + CORS 回退 proxy）。
  // 参考图：从单元「主体映射/参考图」文本自动匹配 02 已生成的 assets/ 图，按 <Picture N> 顺序喂；
  // 匹配不上的槽位可手动改（从资产选图 / 传本地图）。结果落 剧集/<EP>/videos/，采用状态从文件系统派生。
  const VIDEOS_DIR = "videos";
  const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|mkv)$/i;
  // 03「手动出片」数据源：自建单元逐幕出片，内容是标准 H3 块（parseH3 直接解析）。
  const MANUAL_BOARD_FILE = "手动分镜.md";
  const MANUAL_UNIT_PREFIX = "H3-UNIT-M-"; // 手动单元 ID 前缀：-M- 段规避 videos 正则「前缀吞并」串片
  let videoAbort = null;
  if (wfCloseBtn) wfCloseBtn.addEventListener("click", () => { if (wfModal) wfModal.hidden = true; });
  if (wfModal) wfModal.addEventListener("click", (e) => { if (e.target === wfModal) wfModal.hidden = true; });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && wfModal && !wfModal.hidden) wfModal.hidden = true; });
  // 「清除覆写」只绑一次，按当前 owner（02/03）路由到各自闭包。
  if (wfClearBtn) wfClearBtn.addEventListener("click", () => { try { wfModalCtl?.clear?.(); } catch (_) {} });

  const VIDEO_BACKEND_KEY = "manshiguang:story:video-backend";
  let videoBackend = "api";
  try { const b = localStorage.getItem(VIDEO_BACKEND_KEY); if (b === "comfy" || b === "api") videoBackend = b; } catch (_) {}
  function persistVideoBackend() { try { localStorage.setItem(VIDEO_BACKEND_KEY, videoBackend); } catch (_) {} }

  const VIDEO_COMFY_WF_KEY = "manshiguang:story:video-comfy-workflow";
  // 03 出片弹窗「重新推理」用的提示词骨架（默认续写版；内置只列 H3 两张 + 自定义）。
  const VIDEO_SKELETON_KEY = "manshiguang:story:video-skeleton";
  let videoSkeletonId = "builtin-h3-continue";
  try { const s = localStorage.getItem(VIDEO_SKELETON_KEY); if (s) videoSkeletonId = s; } catch (_) {}
  function persistVideoSkeleton(id) { videoSkeletonId = id; try { localStorage.setItem(VIDEO_SKELETON_KEY, id); } catch (_) {} }
  let videoComfyWorkflow = "";
  try { videoComfyWorkflow = localStorage.getItem(VIDEO_COMFY_WF_KEY) || ""; } catch (_) {}
  function persistVideoComfyWorkflow(p) { videoComfyWorkflow = p; try { localStorage.setItem(VIDEO_COMFY_WF_KEY, p); } catch (_) {} }

  const VIDEO_API_KEY = "manshiguang:story:video-api"; // { transitId, model }
  let videoApiTransit = "";
  let videoApiModel = "";
  try {
    const saved = JSON.parse(localStorage.getItem(VIDEO_API_KEY) || "{}");
    videoApiTransit = String(saved.transitId || "");
    videoApiModel = String(saved.model || "");
  } catch (_) {}
  function persistVideoApi() {
    try { localStorage.setItem(VIDEO_API_KEY, JSON.stringify({ transitId: videoApiTransit, model: videoApiModel })); } catch (_) {}
  }

  const VIDEO_RES_KEY = "manshiguang:story:video-resolution";
  let videoResolution = "720P";
  try { const r = localStorage.getItem(VIDEO_RES_KEY); if (["480P", "720P", "1080P", "4K"].includes(r)) videoResolution = r; } catch (_) {}
  function persistVideoResolution() { try { localStorage.setItem(VIDEO_RES_KEY, videoResolution); } catch (_) {} }

  // 03 视频 API 参数（对齐画布视频节点）：比例覆写 / 时长（""=跟分镜 4~15s clamp，固定值原样喂接口）。
  const VIDEO_PARAMS_KEY = "manshiguang:story:video-params";
  let videoRatio = "";
  let videoDurationFixed = "";
  try {
    const saved = JSON.parse(localStorage.getItem(VIDEO_PARAMS_KEY) || "{}");
    videoRatio = String(saved.ratio || "");
    videoDurationFixed = String(saved.duration || "");
  } catch (_) {}
  function persistVideoParams() {
    try { localStorage.setItem(VIDEO_PARAMS_KEY, JSON.stringify({ ratio: videoRatio, duration: videoDurationFixed })); } catch (_) {}
  }

  function videoBackendReady() {
    if (videoBackend === "comfy") return VID.comfyReady();
    return VID.resolveVideoConfig(videoApiTransit || "", "").ready;
  }

  // 各模式可投喂参考图上限：base=0（纯文生）/ first_frame=1 / first_last_frame=2 /
  // reference 按出片后端分流——ComfyUI（H3 ref_images.ref_image_N autogrow 槽）实测最多 9 张，
  // 视频 API 后端仍 3 张（story-video buildVideoBody 只 slice(0,3)）。旧值一律 3 是 story 层
  // 照搬 API 限制的错判：H3 下把第 4 张及以后静默截掉，既不进重新推理喂图、也不写 <Subject N>。
  // 推理/挂图/出片三处统一走此函数，别再各写各的。
  function refImageCap(mode) {
    const m = String(mode || "reference").toLowerCase();
    if (m === "base") return 0;
    if (m === "first_frame") return 1;
    if (m === "first_last_frame") return 2;
    return videoBackend === "comfy" ? 9 : 3;
  }

  // 单元 → 喂给视频接口的参考图（dataURL 给 API、Blob 给 ComfyUI 上传），按模式截断。
  function buildUnitImages(unit, slots) {
    const cap = refImageCap(unit.meta?.["模式"]);
    const list = (slots || []).filter((s) => s.dataUrl).slice().sort((a, b) => a.order - b.order).slice(0, cap);
    return { dataUrls: list.map((s) => s.dataUrl), blobs: list.map((s) => s.blob).filter(Boolean) };
  }

  function clampDuration(metaVal) {
    const n = parseInt(String(metaVal || "").replace(/[^\d]/g, ""), 10);
    if (!Number.isFinite(n)) return undefined;
    return Math.max(4, Math.min(15, n));
  }

  // 本镜出片秒数（ComfyUI 联动用）：手动覆写 ?? 分镜「时长」原值 ?? null（null＝不注入，用面板秒数）。
  function unitSeconds(unit) {
    const ov = Number(unitDurOverride[unit.id]);
    if (Number.isFinite(ov) && ov > 0) return ov;
    const n = parseInt(String(unit.meta?.["时长"] || "").replace(/[^\d]/g, ""), 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  // 生成进度浮层：两个后端都拿不到真实进度（视频 API 只有排队/生成/完成三态、图片 API 整包返回；
  // ComfyUI 的 execution_progress 只在 WebSocket 上，story 走纯 HTTP 代理）。时间折算 EMA 也只是「猜得准」
  // 不是实时——故出片与出图统一：隐藏进度条本体，遮罩上只显示「正在生成中…」。
  function genProgress(card) {
    const bar = card?.querySelector(".video-progress");
    const track = bar?.querySelector(".vp-track");
    const txt = bar?.querySelector(".vp-txt");
    return {
      start() {
        if (!bar) return;
        bar.classList.add("is-on");
        if (track) track.style.display = "none";
        if (txt) txt.textContent = "正在生成中…";
      },
      stop() {
        if (bar) bar.classList.remove("is-on");
        if (track) track.style.display = "";
        if (txt) txt.textContent = "0%";
      },
    };
  }
  const videoProgress = genProgress;
  const imageProgress = genProgress;

  // 出一段视频 → 可写盘 Blob（按当前后端分发）。缺配置/工作流时 throw 中文。
  // voices＝renderVideoConfirm 算好的本镜音色（{voices:[{audioFile,…}], overflow}）；没传＝该镜不带音色。
  // 音频只在 ComfyUI 后端注入：视频 API 请求体（story-video buildVideoBody）没有任何音频字段。
  async function generateOneVideo(unit, slots, voices, signal) {
    const { dataUrls, blobs } = buildUnitImages(unit, slots);
    const prompt = unit.prompt;
    if (videoBackend === "comfy") {
      const vidWf = wfSelPath(videoComfyWorkflow);
      if (!vidWf) throw new Error("ComfyUI 没选视频工作流，请到顶部「ComfyUI 工作流」下拉选一个。");
      const offGroups = await resolveOffGroups(vidWf, wfOffVideo, WF_VIDEO_OFF_KEY, wfSelHit(videoComfyWorkflow));
      let edits = wfSubmitEdits(videoComfyWorkflow, wfParamsVideo[vidWf]); // 模板 def 垫底、覆写覆盖
      const sec = unitSeconds(unit); // 分镜有秒数→覆写工作流秒数字段；没有→用面板值
      if (sec != null && IMG.comfySecondsField) {
        const f = await IMG.comfySecondsField(vidWf, offGroups); // 带 offGroups：关掉的组里秒数字段不注入
        if (f) edits = { ...edits, [f.nodeId]: { ...(edits[f.nodeId] || {}), [f.key]: sec } };
      }
      // 参考音频此刻才读盘（渲染期不碰 blob）：缺一个音色不该毁掉整段片，读失败跳过并告警。
      const epName = currentEpisode()?.name;
      const audios = [];
      for (const v of (voices && voices.voices) || []) {
        if (!v.audioFile || !epName) continue;
        try {
          const file = await FS.readBlob(state.token, `剧集/${epName}/${VOICES_DIR}/${v.audioFile}`);
          audios.push({ blob: file, fileName: v.audioFile });
        } catch (error) {
          toast(`参考音色 ${v.audioFile} 读取失败，本段未注入：${error?.message || error}`, true);
        }
      }
      const result = await VID.generateVideoComfy({
        prompt, images: blobs, audios, workflowPath: vidWf,
        paramEdits: edits, offGroups, authoritative: videoComfyAuth,
        onWarn: (msg) => toast(msg, true),
        backend: "auto", // 任务池自动挑空闲机（批量并发由 runVideoBatch 限路）
        signal,
      });
      const blob = await VID.resultToBlob(result, signal);
      if (result.comfySource) blob.comfySource = result.comfySource; // 出片落盘成功后据此清理 ComfyUI 原文件
      return blob;
    }
    const durFixed = Number(videoDurationFixed) || 0;
    const result = await VID.generateVideo({
      prompt, images: dataUrls, duration: durFixed || clampDuration(unitDurOverride[unit.id] ?? unit.meta?.["时长"]),
      aspectRatio: videoRatio || "16:9", resolution: videoResolution,
      profileId: videoApiTransit || undefined, model: videoApiModel || undefined, signal,
    });
    return await VID.resultToBlob(result, signal);
  }

  /* ---- 采用状态：文件系统为准（镜像 assets 那套，目录 videos/、扩展名 mp4/webm/mov…） ---- */
  // 视频落盘目录：出片＝videos/，手动出片＝videos/manual/（物理分开，资源管理器一眼区分）。
  // 靠 manual 参传，不靠 unit.id 前缀猜——用户可自改手动幕 ID，前缀不保证是 -M-。
  // writeBinary 会自动建父目录、listDir 缺目录返回空，首版命名天然正确。
  const videosDir = (epName, manual) => `剧集/${epName}/${VIDEOS_DIR}${manual ? "/manual" : ""}`;
  async function listUnitVideos(epName, unitId, manual) {
    let files = [];
    try { files = (await FS.listDir(state.token, videosDir(epName, manual))).files.map((f) => f.name); } catch (_) { return []; }
    return files.filter((n) => new RegExp(`^${escapeRegExp(unitId)}(-\\d+)?${VIDEO_EXT_RE.source}$`, "i").test(n));
  }
  // 与 latestAdopted 同口径：先比 mtime 再比 -N 序号（删中间版本后重出片会补空位落回小序号）。
  async function latestAdoptedVideo(epName, unitId, manual) {
    const names = await listUnitVideos(epName, unitId, manual);
    if (!names.length) return "";
    if (names.length === 1) return names[0];
    const num = (n) => { const m = /-(\d+)\./.exec(n); return m ? Number(m[1]) : 1; };
    const dir = videosDir(epName, manual);
    const times = {};
    try {
      for (const f of (await FS.listDirDetail(state.token, dir, names)).files) times[f.name] = f.lastModified || 0;
    } catch (_) { /* 拿不到时间戳退化成按序号 */ }
    names.sort((a, b) => ((times[a] || 0) - (times[b] || 0)) || (num(a) - num(b)) || a.localeCompare(b));
    return names[names.length - 1];
  }
  async function removeUnitVideos(epName, unitId, manual) {
    const names = await listUnitVideos(epName, unitId, manual);
    for (const n of names) await FS.removeFile(state.token, `${videosDir(epName, manual)}/${n}`);
    return names.length;
  }
  async function nextVideoName(epName, unitId, mime, manual) {
    const ext = /webm/i.test(String(mime || "")) ? "webm" : /quicktime|mov/i.test(String(mime || "")) ? "mov" : "mp4";
    const files = await listUnitVideos(epName, unitId, manual);
    let n = 2;
    while (files.includes(`${unitId}-${n}.${ext}`)) n++;
    return files.length ? `${unitId}-${n}.${ext}` : `${unitId}.${ext}`;
  }
  async function saveVideoBlob(ep, unitId, blob, mime, manual) {
    const name = await nextVideoName(ep.name, unitId, mime, manual);
    await FS.writeBinary(state.token, `${videosDir(ep.name, manual)}/${name}`, blob, mime || "video/mp4");
    if (blob.comfySource && takeoverOnFor(unitId)) takeOverComfySource(blob.comfySource);
    return name;
  }

  /* ---- 参考图自动解析 ---- */
  function normalizeName(value) {
    return String(value || "").replace(/[\s「」『』“”"'·．.（）()【】\[\]:：=<>、\-_／/]/g, "").toLowerCase();
  }
  // 主体映射/参考图 → Picture 槽（纯函数在 story-render.js，测试可直接测同一份实现）。
  const parsePictureSlots = (unit) => RENDER.parsePictureSlots(unit);
  // REF 键里这些段是命名脚手架，不参与与 IMG-ID 的词元匹配。
  const REF_STOP = new Set(["REF", "LAYOUT", "SCENE", "ENV", "BG", "PROP", "LOC", "STATE", "VAR", "CHAR", "LOOK", "VIEW", "SHOT", "IMG"]);
  function nameBigrams(str) {
    const out = new Set();
    for (let i = 0; i + 2 <= str.length; i++) out.add(str.slice(i, i + 2));
    return out;
  }
  function matchAsset(charName, refKey, assetItems, imgId) {
    // 映射行写了 IMG-ID：精确命中即用（「附带已采用图」新协议的主路径），大小写不敏感。
    if (imgId) {
      const exact = assetItems.find((a) => String(a.id).toUpperCase() === String(imgId).toUpperCase());
      if (exact) return exact;
    }
    const want = normalizeName(charName);
    // 手动卡=用户明确意图：归一化同名时直接优先（自定义图覆盖同名自动卡；异名槽位不误伤，如「陈诚公寓」≠「陈诚」）。
    const manualExact = want ? assetItems.find((a) => a.isManual && normalizeName(a.name) === want) : null;
    if (manualExact) return manualExact;
    const nameScore = (a) => {
      const n = normalizeName(a.name);
      if (!want || !n) return 0;
      if (n === want) return 99;
      let s = 0;
      for (const g of nameBigrams(want)) if (n.includes(g)) s++;
      return s;
    };
    const typeRank = (a) => (/定妆|四视图|全景|four|3?view/i.test(String(a.name || "")) ? 0 : 1);
    let hit = null;
    if (refKey) {
      const keyTok = refKey.toUpperCase().split(/[-_]/).filter((t) => t.length >= 2 && !REF_STOP.has(t));
      if (keyTok.length) {
        let best = null, bestScore = -1;
        for (const a of assetItems) {
          const seg = String(a.id).toUpperCase().split(/[-_]/).filter((t) => t && t !== "IMG");
          let inter = 0;
          for (const kt of keyTok) if (seg.some((s) => s === kt || (kt.length >= 3 && s.includes(kt)))) inter++;
          if (!inter) continue;
          const score = inter * 20 - seg.length - typeRank(a) * 3 + nameScore(a);
          if (score > bestScore) { bestScore = score; best = a; }
        }
        hit = best;
      }
    }
    if (hit) return hit;
    if (!want) return null;
    // 精确名 → 包含（角色名是资产名的一部分，如「母亲」⊂「母亲家居服四视图」）。
    const pool = assetItems.filter((a) => {
      const n = normalizeName(a.name);
      return n === want || n.includes(want) || (want.length >= 3 && n.length >= 3 && want.includes(n));
    });
    if (pool.length) return pool.slice().sort((a, b) => typeRank(a) - typeRank(b))[0];
    // 模糊兜底：二元字重合度（「十二岁的陈诚」→「陈诚 十二岁 年龄变体四视图」）。
    const fuzzy = assetItems.map((a) => ({ a, s: nameScore(a) })).filter((c) => c.s >= 2).sort((x, y) => y.s - x.s);
    return fuzzy.length ? fuzzy[0].a : null;
  }
  // 槽位 id → 图文件 → dataURL（供喂接口）+ blob（供 ComfyUI 上传）+ 缩略 objectURL。
  // id 两种：`LOCAL-…`＝卡上本地上传落盘的精确文件名；其余＝02 资产 IMG-ID（跟随其最新采用图）。
  async function resolveSlotFile(ep, id, order, picture, charName) {
    const local = isLocalRefId(id);
    const fileName = local ? id : await latestAdopted(ep.name, id);
    if (!fileName) return { order, picture, charName, refId: id, imgId: local ? "" : id, fileName: "", dataUrl: "", blob: null, thumbUrl: "", status: local ? "unmatched" : "no-adoption" };
    try {
      const file = await FS.readBlob(state.token, `剧集/${ep.name}/${ASSETS_DIR}/${fileName}`);
      const dataUrl = await GEN.downscaleToDataUrl(file, 1024, 0.8);
      return { order, picture, charName, refId: id, imgId: local ? "" : id, fileName, dataUrl, blob: file, thumbUrl: URL.createObjectURL(file), status: local ? "manual" : "ok" };
    } catch (error) {
      return { order, picture, charName, refId: id, imgId: local ? "" : id, fileName, dataUrl: "", blob: null, thumbUrl: "", status: "unmatched", error: error?.message || String(error) };
    }
  }
  // 记录条目 → 槽位。空 id＝占位槽（没资产，不喂图）；缺文件的 LOCAL 槽保留占位，让用户看得见并手动处理。
  // 03 出片「禁用出片」命中判据：只看 02 资产槽（imgId 非空；LOCAL 槽 imgId="" 天然豁免），大小写归一。
  const isExportOff = (slot, exportOff) =>
    !!exportOff && !!slot && !!slot.imgId && exportOff.has(String(slot.imgId).toUpperCase());
  // 禁用出片槽＝置灰不投喂：清 dataUrl/blob（buildUnitImages 只喂 dataUrl），保留 thumbUrl/fileName/imgId（卡面仍可见、slotsToRefs 记录不丢、可逆）。
  function markExportOff(slots, exportOff) {
    (slots || []).forEach((s) => { if (isExportOff(s, exportOff)) { s.exportOff = true; s.dataUrl = ""; s.blob = null; } });
    return slots;
  }
  async function slotsFromRecord(ep, entries, assetItems, exportOff) {
    const out = [];
    for (const s of entries || []) {
      const picture = s.picture || out.length + 1;
      if (!s.id) { out.push({ order: out.length + 1, picture, charName: "", refId: "", imgId: "", fileName: "", dataUrl: "", blob: null, thumbUrl: "", status: "unmatched" }); continue; }
      const asset = !isLocalRefId(s.id) && (assetItems || []).find((a) => String(a.id).toUpperCase() === String(s.id).toUpperCase());
      out.push(await resolveSlotFile(ep, s.id, out.length + 1, picture, asset ? (asset.name || s.id) : ""));
    }
    return markExportOff(out, exportOff);
  }
  async function resolveUnitReferences(unit, assetItems, ep, exportOff) {
    const parsed = parsePictureSlots(unit);
    const out = [];
    for (const p of parsed) {
      // 分镜正文已点名 IMG-ID 且该资产禁用出片＝直接落「未匹配」占位，绝不退落到同名模糊匹到别的启用资产（落错图比缺图更坏）。
      if (exportOff && p.imgId && exportOff.has(String(p.imgId).toUpperCase())) {
        out.push({ order: out.length + 1, picture: p.picture, charName: p.charName, refId: "", imgId: "", fileName: "", dataUrl: "", blob: null, thumbUrl: "", status: "unmatched" }); continue;
      }
      const asset = matchAsset(p.charName, p.refKey, assetItems, p.imgId);
      if (!asset) { out.push({ order: out.length + 1, picture: p.picture, charName: p.charName, refId: "", imgId: "", fileName: "", dataUrl: "", blob: null, thumbUrl: "", status: "unmatched" }); continue; }
      out.push(await resolveSlotFile(ep, asset.id, out.length + 1, p.picture, p.charName || asset.name));
    }
    return markExportOff(out, exportOff);
  }

  /* ---- 03 手动出片：自建单元（手动分镜.md，H3 块格式）的读写与新增弹框 ---- */
  async function readManualBoard(epName) {
    try {
      return (await FS.readText(state.token, `剧集/${epName}/${MANUAL_BOARD_FILE}`)).text;
    } catch (error) {
      if (error?.name === "NotFoundError") return ""; // 还没有任何手动卡＝正常起点
      throw error;
    }
  }

  // 下一个手动单元 ID：H3-UNIT-M-001 起，取现有（含手改文件里跳号的）最大号 +1。
  function nextManualUnitId(existingIds) {
    let max = 0;
    existingIds.forEach((id) => {
      const m = /^H3-UNIT-M-(\d+)$/i.exec(String(id || ""));
      if (m) max = Math.max(max, Number(m[1]));
    });
    return MANUAL_UNIT_PREFIX + String(max + 1).padStart(3, "0");
  }

  // 追加一个手动单元块。撞号拦截：手动分镜.md 与 H3分镜.md 的 id 全集都要查——
  // id 同时是 出片参考图.md/adoptedVideo/音色 的 map key，跨文件撞号＝两条链路串数据。
  async function addManualUnit(epName, fields) {
    const oldText = await readManualBoard(epName);
    const ids = new Set(RENDER.parseH3(oldText).units.map((u) => u.id));
    try {
      const h3 = (await FS.readText(state.token, `剧集/${epName}/H3分镜.md`)).text;
      RENDER.parseH3(h3).units.forEach((u) => ids.add(u.id));
    } catch (_) { /* 没有 H3分镜.md 就没得撞 */ }
    if (ids.has(fields.id)) throw new Error(`单元 ID ${fields.id} 已存在（手动分镜或 H3分镜），换一个再存`);
    const block = RENDER.serializeH3Unit(fields);
    const next = oldText.trim() ? oldText.replace(/\s+$/, "") + "\n\n" + block + "\n" : block + "\n";
    if (RENDER.parseH3(next).units.length <= RENDER.parseH3(oldText).units.length) {
      throw new Error("新单元存进去解析不回来，已放弃写入");
    }
    await FS.writeText(state.token, `剧集/${epName}/${MANUAL_BOARD_FILE}`, next);
    await rescanEpisodeFiles(epName);
    return true;
  }

  // 删整幕：切掉该单元块（其余字节不动），校验只少这一个单元。
  async function removeManualUnit(epName, unitId) {
    const oldText = await readManualBoard(epName);
    const next = RENDER.removeH3UnitBlock(oldText, unitId);
    const before = RENDER.parseH3(oldText).units.length;
    const after = RENDER.parseH3(next).units.length;
    if (after !== before - 1) throw new Error("删除后单元数异常，已放弃写入");
    await FS.writeText(state.token, `剧集/${epName}/${MANUAL_BOARD_FILE}`, next);
    await rescanEpisodeFiles(epName);
    return true;
  }

  // 新增弹框（仿 02「新增自定义资产卡」openManuDialog 的遮罩/Esc/点遮罩关模式）。
  async function openManualUnitDialog(ep, reload) {
    document.querySelectorAll(".confirm-manu-modal").forEach((m) => m.remove());
    let defaultId = MANUAL_UNIT_PREFIX + "001";
    try {
      defaultId = nextManualUnitId(RENDER.parseH3(await readManualBoard(ep.name)).units.map((u) => u.id));
    } catch (_) { /* 读不到用 001 起步，保存时仍会撞号拦截 */ }
    const overlay = el("div", "confirm-manu-modal");
    const box = el("div", "confirm-manu-box");
    box.innerHTML = "<strong style='display:block;margin:0 0 14px;font-size:15px;'>新增自建单元（一幕）</strong>";
    const field = (label, cls, val) => {
      const row = el("div", "confirm-manu-row");
      row.appendChild(el("label", "confirm-manu-label", label));
      const inp = el("input", "confirm-manu-input " + cls);
      inp.type = "text"; inp.autocomplete = "off"; inp.value = val || "";
      row.appendChild(inp);
      return inp;
    };
    const areaField = (label, cls, ph) => {
      const row = el("div", "confirm-manu-row");
      row.appendChild(el("label", "confirm-manu-label", label));
      const ta = document.createElement("textarea");
      ta.className = "confirm-manu-input " + cls;
      ta.rows = 5; ta.spellcheck = false; ta.placeholder = ph;
      ta.style.cssText = "width:100%;box-sizing:border-box;resize:vertical;font:12.5px/1.55 inherit";
      row.appendChild(ta);
      return ta;
    };
    const idInp = field("单元 ID（自动排号，可改）", "confirm-manu-id", defaultId);
    const titleInp = field("标题（可选）", "confirm-manu-name", "");
    const durInp = field("时长（秒，4–15）", "confirm-manu-dur", "8");
    const modeRow = el("div", "confirm-manu-row");
    modeRow.appendChild(el("label", "confirm-manu-label", "分镜模式（决定参考图上限：reference 9 张·首尾帧 2·首帧 1·base 不喂图）"));
    const modeCombo = comboSelect([
      { value: "reference", label: "reference（多参考图）" },
      { value: "first_frame", label: "first_frame（首帧）" },
      { value: "first_last_frame", label: "first_last_frame（首尾帧）" },
      { value: "base", label: "base（纯文生视频）" },
    ]);
    modeCombo.el.classList.add("confirm-manu-tag");
    modeRow.appendChild(modeCombo.el);
    const enTa = areaField("英文提示词正文（出片投喂这段，<Subject>/<Picture>/<Audio> 写法同 H3）", "confirm-manu-en",
      "<Subject 1> is the young man …\n<Subject 2> is a reference for <Picture 2> …");
    const zhTa = areaField("中文对照（可选，仅展示/对照用）", "confirm-manu-zh", "");
    const actionsRow = el("div", "confirm-manu-actions");
    const saveBtn = el("button", "btn-primary confirm-manu-save", "保存");
    saveBtn.type = "button";
    const cancelBtn = el("button", "btn-ghost confirm-manu-cancel", "取消");
    cancelBtn.type = "button";
    actionsRow.append(saveBtn, cancelBtn);
    box.append(idInp.parentElement, titleInp.parentElement, durInp.parentElement, modeRow, enTa.parentElement, zhTa.parentElement, actionsRow);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    enTa.focus();
    const close = () => { overlay.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = (e) => { if (e.key === "Escape" && !openCombo) close(); };
    overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
    document.addEventListener("keydown", onKey);
    cancelBtn.addEventListener("click", close);
    saveBtn.addEventListener("click", async () => {
      const id = idInp.value.trim().replace(/[^A-Za-z0-9\-_]/g, "");
      if (!/^H3-UNIT-[A-Za-z0-9\-_]+$/.test(id)) { toast("ID 需以 H3-UNIT- 开头（仅字母数字和 -_），否则解析不回来", true); idInp.focus(); return; }
      // 正文可留空：先建空幕占位、之后在卡上「提示词」弹窗补写（手动卡没正文时该按钮不禁用）。
      const durRaw = durInp.value.replace(/[^\d]/g, "");
      saveBtn.disabled = true;
      try {
        await addManualUnit(ep.name, {
          id, title: titleInp.value.trim().slice(0, 60),
          dur: durRaw || "", mode: modeCombo.value || "reference",
          prompt: enTa.value.trim(), contrast: zhTa.value.trim(),
        });
        close();
        toast(`已新增 ${id}`);
        await reload();
      } catch (error) {
        toast("新增失败：" + (error?.message || error), true);
        saveBtn.disabled = false;
      }
    });
  }

  /* ---- 出片确认台（opts.manual＝「手动出片」：数据源 手动分镜.md、空态不拦、批量栏加「＋ 新增单元」） ---- */
  async function renderVideoConfirm(host, text, opts = {}) {
    const manual = !!opts.manual;
    host.replaceChildren(el("div", "confirm-loading", "正在整理分镜单元…"));
    const ep = currentEpisode();
    if (!ep) { host.replaceChildren(el("div", "file-note", noEpHint())); return; }
    const parsed = RENDER.parseH3(text);
    const seen = new Set();
    const units = parsed.units.filter((u) => (seen.has(u.id) ? false : (seen.add(u.id), true)));
    if (!units.length && !manual) {
      host.replaceChildren(el("div", "file-note", "<strong>没解析出 H3-UNIT 单元</strong>先用「剧本转分镜」生成 H3分镜.md。"));
      return;
    }
    // 「禁用出片」（02 确认台维护的另一张表）：被禁资产不进 03 出片——先过滤匹配池
    // （下拉/自动匹配/音色候选都吃这个池），已挂槽位再按 imgId 单独置灰不投喂。
    const exportOff = await readDisabledAssets(ep.name, DISABLED_EXPORT_FILE);
    let assetItems = [];
    try {
      const md = await FS.readText(state.token, `剧集/${ep.name}/资产生图提示词.md`);
      assetItems = RENDER.parseAssetPrompts(md.text).items;
    } catch (_) { assetItems = []; }
    // 02「＋新增卡片」手动卡（手动资产.md）一并进匹配池：其采用图同落 assets/，latestAdopted 能取到。
    try {
      (await readManualAssets(ep.name)).forEach((mm) => {
        if (!assetItems.some((i) => String(i.id).toUpperCase() === String(mm.id).toUpperCase())) {
          assetItems.push({ id: mm.id, name: mm.name || "", tag: mm.tag || "", isManual: true });
        }
      });
    } catch (_) { /* 手动卡读失败不硬拦出片 */ }
    if (exportOff.size) {
      assetItems = assetItems.filter((a) => !exportOff.has(String(a.id).toUpperCase()));
    }

    // 槽位记录（出片参考图.md）：有记录的单元按记录还原（含本地上传图与手动删槽），没有＝自动匹配。
    const refsRecord = await readUnitRefs(ep.name);
    const refsByUnit = {};
    const adoptedVideo = {};
    await Promise.all(units.map(async (u) => {
      refsByUnit[u.id] = Array.isArray(refsRecord[u.id])
        ? await slotsFromRecord(ep, refsRecord[u.id], assetItems, exportOff)
        : await resolveUnitReferences(u, assetItems, ep, exportOff);
      adoptedVideo[u.id] = await latestAdoptedVideo(ep.name, u.id, manual);
    }));

    // 本镜音色：顺「单元参考图槽 → slot.imgId（02 资产 ID）」取，不新增映射。
    // 多角色全注入（用户拍板），按 assetId 去重、封顶 3 段（对齐 ComfyUI DT audios 上限）；
    // LOCAL 槽 imgId 为空天然跳过。渲染期只记文件名，不读 blob（音频可能几 MB，出片时才取）。
    const voiceByItem = await buildVoiceByItem(ep.name, assetItems);
    const VOICE_MAX = 3;
    const voicesByUnit = {};
    units.forEach((u) => {
      const list = [];
      const seenId = new Set();
      (refsByUnit[u.id] || []).slice().sort((a, b) => (a.picture || 0) - (b.picture || 0)).forEach((slot) => {
        const id = slot.imgId;
        // 禁用出片的槽不投喂，其音色也不进 <Audio>（池子已滤掉该 ID，这里显式跳过更稳）。
        if (!id || slot.exportOff || seenId.has(id)) return;
        const v = voiceByItem[id];
        if (!v || (!v.audioFile && !v.voiceId)) return;
        seenId.add(id);
        list.push({ assetId: id, name: slot.charName || id, audioFile: v.audioFile, voiceId: v.voiceId });
      });
      if (list.length) voicesByUnit[u.id] = { voices: list.slice(0, VOICE_MAX), overflow: Math.max(0, list.length - VOICE_MAX) };
    });
    // 槽位改动只写「这一单元」的记录（其余单元保持无记录＝继续按分镜自动匹配，分镜改了也跟得上）。
    // drop=true 删掉本单元记录（「重新自动匹配」）。读写都走 FS，失败由调用处 toast 提示。
    const persistRefs = async (unitId, drop) => {
      if (drop) delete refsRecord[unitId];
      else refsRecord[unitId] = slotsToRefs(refsByUnit[unitId]);
      await writeUnitRefs(ep.name, refsRecord);
    };
    // 本单元是否有手动记录（决定「重新自动匹配」要不要先确认）。
    const hasRefsRecord = (unitId) => Array.isArray(refsRecord[unitId]);

    host.replaceChildren();
    const doneCount = units.filter((u) => adoptedVideo[u.id]).length;
    const statBar = el("div", "sp-stats");
    statBar.innerHTML =
      `<span class="sp-stat"><b>${units.length}</b>分镜单元</span>` +
      `<span class="sp-stat"><b>${doneCount}</b>已出片</span>` +
      `<span class="sp-stat${doneCount < units.length ? " is-warn" : ""}"><b>${units.length - doneCount}</b>待出片</span>`;
    host.appendChild(statBar);

    const abortBtn = el("button", "btn-ghost btn-danger confirm-abort", "停止出片");
    abortBtn.type = "button";
    abortBtn.hidden = true;
    abortBtn.title = "中止当前出片：停掉批量队列，同时中止所有正在单独出片的卡；已出并采用的视频不回收。没有出片在跑时本按钮隐藏。";
    abortBtn.addEventListener("click", () => {
      if (videoAbort) videoAbort.abort();
      document.querySelectorAll(".video-card").forEach((c) => c._genAbort?.abort?.());
    });
    let genCount = 0;
    const setVideoActive = (on) => { genCount = Math.max(0, genCount + (on ? 1 : -1)); abortBtn.hidden = genCount === 0; };

    // 出片设置（对齐数字人 出片设置结构：「出片设置」分区＋后端说明＋工作流/操作一排＋提示词骨架行），
    // 但保留剧情导演台原有的视频 API 后端（说明块据此分流）。
    const batch = el("div", "confirm-batch vg-panel");
    const secBar = el("div", "vg-sec");
    secBar.appendChild(el("span", "vg-sec-num", "03"));
    secBar.appendChild(el("span", "vg-sec-title", "出片设置"));
    secBar.appendChild(el("span", "vg-sec-note", "工作流 / 分组 / 出片操作（参考图与音色在每张出片卡里设）"));
    batch.appendChild(secBar);

    const lockBox = el("div", "vg-note");
    const lockP = el("p");
    lockP.appendChild(el("b", null, "ComfyUI 走工作流，视频 API 走中转。"));
    lockP.appendChild(document.createTextNode(
      "参考音色只喂 ComfyUI 的工作流音频槽（LoadAudio / DT_MediaLoader）；视频 API 后端没有音频入参，出片不带音色。"
      + "参考图两条后端都吃：ComfyUI 走参考图槽（上限 9 张），视频 API 只截前 3 张。",
    ));
    lockBox.appendChild(lockP);
    batch.appendChild(lockBox);

    const backRow = el("div", "confirm-backrow");
    backRow.appendChild(el("span", "task-label", "出片后端"));
    const apiBtn = el("button", "btn-ghost confirm-back" + (videoBackend === "api" ? " is-active" : ""), "视频 API");
    apiBtn.type = "button";
    const comfyBtn = el("button", "btn-ghost confirm-back" + (videoBackend === "comfy" ? " is-active" : ""), "ComfyUI");
    comfyBtn.type = "button";
    backRow.append(apiBtn, comfyBtn);
    batch.appendChild(backRow);

    const wfRow = el("div", "vg-comfy-fields" + (videoBackend === "comfy" ? "" : " is-hidden"));
    const wfField = el("div", "vg-field");
    wfField.appendChild(el("label", null, "视频工作流（模板置顶）"));
    const wfCombo = comboSelect([]);
    wfCombo.el.classList.add("vg-wf-combo");
    wfField.appendChild(wfCombo.el);
    wfRow.appendChild(wfField);
    const wfParamBtn = el("button", "btn-ghost btn-mini", "工作流参数…");
    wfParamBtn.type = "button";
    wfParamBtn.title = "分组开关 / 常用参数置顶 / 参数覆写";
    wfParamBtn.addEventListener("click", () => openVideoWfModal());
    wfRow.appendChild(wfParamBtn);
    const vgWfInfo = el("div", "vg-subrow");
    const wfNote = el("span", "task-hint confirm-wf-note", "");
    vgWfInfo.appendChild(wfNote);
    // 后端切换不重建卡片，卡面上的「音色仅 ComfyUI 生效」注记要手动跟着显隐。
    const syncVoiceNotes = () => {
      document.querySelectorAll(".video-voice-api-note").forEach((n) => { n.hidden = videoBackend === "comfy"; });
    };
    const all = el("button", "btn-primary confirm-all", "生成已勾缺片");
    all.type = "button";
    all.title = "只出下方打勾、且还没出片的单元；不想出哪段就叉掉那张的勾。出片进行中＝点一下停止整批。";
    const selectAll = el("button", "btn-ghost btn-mini confirm-check-all", "全勾");
    selectAll.type = "button";
    const selectNone = el("button", "btn-ghost btn-mini confirm-check-none", "全不勾");
    selectNone.type = "button";
    const actionBtns = [all, selectAll, selectNone, abortBtn];
    if (manual) {
      // 「＋ 新增单元」常驻批量栏（空态也要有，否则新 tab 加不了第一张卡）。
      const addBtn = el("button", "btn-primary confirm-add-unit", "＋ 新增单元");
      addBtn.type = "button";
      addBtn.title = "自建一幕：填标题/时长/模式/提示词，存进 手动分镜.md（与 H3分镜.md 互不干扰），出片链路与上方卡片完全相同。";
      addBtn.addEventListener("click", () => openManualUnitDialog(ep, () => loadView(host)));
      actionBtns.unshift(addBtn);
    }

    // 视频 API 行：中转 + 模型 + 分辨率 + 比例/时长（仅 api 后端）。
    const apiRow = el("div", "vg-api-fields" + (videoBackend === "api" ? "" : " is-hidden"));
    const trField = el("div", "vg-field");
    trField.appendChild(el("label", null, "视频 API 中转"));
    const transitCombo = comboSelect([]);
    transitCombo.el.classList.add("vg-transit-combo");
    trField.appendChild(transitCombo.el);
    const mdField = el("div", "vg-field");
    mdField.appendChild(el("label", null, "模型"));
    const modelCombo = comboSelect([]);
    modelCombo.el.classList.add("vg-model-combo");
    mdField.appendChild(modelCombo.el);
    const resField = el("div", "vg-field");
    resField.appendChild(el("label", null, "分辨率"));
    const resSeg = el("div", "vg-seg");
    const RES_OPTS = [["480P", "480P"], ["720P", "720P"], ["1080P", "1080P"], ["4K", "4K"]];
    const resBtns = RES_OPTS.map(([value, text]) => {
      const b = el("button", "btn-ghost confirm-back" + (videoResolution === value ? " is-active" : ""), text);
      b.type = "button";
      b.addEventListener("click", () => {
        videoResolution = value; persistVideoResolution();
        resBtns.forEach((x) => x.classList.remove("is-active"));
        b.classList.add("is-active");
      });
      resSeg.appendChild(b);
      return b;
    });
    resField.appendChild(resSeg);
    apiRow.append(trField, mdField, resField);
    const ratioField = el("div", "vg-field");
    ratioField.appendChild(el("label", null, "比例"));
    const ratioSeg = el("div", "vg-seg");
    ratioField.appendChild(ratioSeg);
    segmentInto(ratioSeg, " ",
      [["", "16:9"], ["9:16", "9:16"], ["1:1", "1:1"], ["3:2", "3:2"], ["2:3", "2:3"], ["4:3", "4:3"], ["3:4", "3:4"], ["21:9", "21:9"]],
      () => videoRatio, (v) => { videoRatio = v; persistVideoParams(); });
    if (ratioSeg.firstChild) ratioSeg.removeChild(ratioSeg.firstChild); // segmentInto 会塞一个空 label
    const durField = el("div", "vg-field");
    durField.appendChild(el("label", null, "时长"));
    const durSeg = el("div", "vg-seg");
    durField.appendChild(durSeg);
    segmentInto(durSeg, " ",
      [["", "跟分镜"], ["4", "4s"], ["5", "5s"], ["6", "6s"], ["8", "8s"], ["10", "10s"], ["12", "12s"], ["15", "15s"], ["30", "30s"]],
      () => videoDurationFixed, (v) => { videoDurationFixed = v; persistVideoParams(); });
    if (durSeg.firstChild) durSeg.removeChild(durSeg.firstChild);
    apiRow.append(ratioField, durField);
    // 「存后删除原文件」改成逐出片卡勾选（见 videoCard）：全局键只作新卡默认值，批量栏不再放开关。

    // ComfyUI 行：工作流参数按钮与出片操作同一排，状态注记在下方细分行。
    const comfyActions = el("div", "vg-actions");
    const apiActions = el("div", "vg-actions" + (videoBackend === "api" ? "" : " is-hidden"));
    // 按钮只能挂一处：切换后端时把同一批按钮搬过去，事件不丢。
    const moveActions = (host) => { host.append(...actionBtns); };
    moveActions(videoBackend === "comfy" ? comfyActions : apiActions);
    wfRow.appendChild(comfyActions);
    batch.appendChild(wfRow);
    batch.appendChild(vgWfInfo);
    batch.appendChild(apiRow);
    batch.appendChild(apiActions);

    // 提示词骨架（可选，配合本页出片卡「提示词」弹窗的重新推理）；与数字人 出片设置 第二行同构。
    const skFields = el("div", "vg-fields");
    const skField = el("div", "vg-field");
    skField.appendChild(el("label", null, "提示词骨架（可选，配合出片卡「提示词」弹窗）"));
    const skCombo = comboSelect([]);
    skCombo.el.classList.add("vg-skel-combo");
    skField.appendChild(skCombo.el);
    skFields.appendChild(skField);
    const H3_TPL_IDS = new Set(["builtin-h3-storyboard", "builtin-h3-continue"]);
    const skItems = (GEN ? GEN.templates() : [])
      .filter((t) => !t.builtin || H3_TPL_IDS.has(t.id))
      .map((t) => ({ value: t.id, label: t.builtin ? t.name : t.name + "（自定义）" }));
    skCombo.setOptions(skItems.length ? skItems : [{ value: "builtin-h3-continue", label: "H3 分镜 · 续写" }]);
    // 旧存档选过已失效的内置 → 回落续写版
    if (!skCombo.hasOption(videoSkeletonId)) persistVideoSkeleton("builtin-h3-continue");
    skCombo.value = videoSkeletonId;
    skCombo.el.title = "出片卡「提示词」弹窗里重新推理时当 system 的写法骨架。默认「续写」版；要更完整的六段规则选「整篇」版，自定义模板来自设置页。";
    skCombo.onChange((id) => persistVideoSkeleton(id));
    skFields.appendChild(skField);
    if (GEN && typeof GEN.previewConfig === "function") {
      const pc = GEN.previewConfig();
      const bit = pc.ready
        ? `文本 API：${pc.name}${pc.model ? " · " + pc.model : " · 用该配置默认模型"}`
        : `文本 API 未就绪：${pc.name || "—"}（缺 ${pc.missing.join("、")}，去 设置→API设置）`;
      skFields.appendChild(el("span", "vg-hint" + (pc.ready ? "" : " is-warn"), bit));
    }
    batch.appendChild(skFields);
    host.appendChild(batch);

    // ComfyUI 工作流参数弹层：分组开关 / 常驻参数 / 参数覆写 / 批量并发（参考数字人 #wfModal）。
    let wfFields = [];
    let wfGroups = [];
    let wfCurOff = [];
    let wfTplMissing = [];
    let wfPinsOpen = false;
    let wfLoadedPath = "";
    let wfLoadedOffSig = "";
    const WF_PINS_KEY = WF_VIDEO_PARAMS_KEY + ":pins";
    const readWfPins = () => {
      try { const o = JSON.parse(localStorage.getItem(WF_PINS_KEY) || "{}"); return o && typeof o === "object" ? o : {}; } catch (_) { return {}; }
    };
    const writeWfPins = (map) => { try { localStorage.setItem(WF_PINS_KEY, JSON.stringify(map)); } catch (_) {} };
    const vgPins = () => {
      const list = readWfPins()[wfSelPath(videoComfyWorkflow)] || [];
      return Array.isArray(list) ? list.filter((id) => wfFields.some((f) => f.id === id)) : [];
    };
    const vgCurWfEdits = () => (wfParamsVideo[wfSelPath(videoComfyWorkflow)] = wfParamsVideo[wfSelPath(videoComfyWorkflow)] || {});
    const vgSetWfVal = (f, v) => {
      const curE = vgCurWfEdits();
      curE[f.nodeId] = curE[f.nodeId] || {};
      if (v === "" || v == null) delete curE[f.nodeId][f.key];
      else curE[f.nodeId][f.key] = v;
      persistWfParams(WF_VIDEO_PARAMS_KEY, wfParamsVideo); // 不重绘：控件已是新值；重绘会丢焦点与滚动位置
    };
    const vgSavedWfVal = (f) => (vgCurWfEdits()[f.nodeId] && f.key in vgCurWfEdits()[f.nodeId] ? vgCurWfEdits()[f.nodeId][f.key] : f.value);

    function vgConcurrencyRow() {
      const row = el("div", "wf-conc-row");
      const lbl = el("span", "task-label", "批量并发");
      lbl.title = "ComfyUI 批量生成同时提交给几台机器（自动分配挑任务池里最闲的）。实际并发 = min(这里, 任务池机器数)；1＝逐台串行。只影响 ComfyUI 后端，视频 API 保持串行。";
      row.appendChild(lbl);
      for (const n of [1, 2, 3, 4]) {
        const b = el("button", "btn-ghost confirm-back wf-conc" + (comfyConcurrency === n ? " is-active" : ""), String(n));
        b.type = "button";
        b.addEventListener("click", () => {
          comfyConcurrency = n;
          persistComfyConcurrency();
          document.querySelectorAll(".wf-conc").forEach((x) => x.classList.toggle("is-active", x.textContent === String(n)));
          paintVideoWfSheet();
        });
        row.appendChild(b);
      }
      const pool = comfyPoolSize();
      row.appendChild(el("span", "task-hint", pool > 1 ? `（池内 ${pool} 台可用）` : "（任务池只有 1 台，先在「ComfyUI 设置」把机器勾进池才能并行）"));
      return row;
    }

    function vgWfControl(f) {
      const box = el("div", "wp-param");
      const v = vgSavedWfVal(f);
      if (f.kind === "combo" && f.options) {
        const sel = el("select", "wp-input");
        f.options.forEach((o) => { const op = el("option"); op.value = String(o); op.textContent = String(o); sel.appendChild(op); });
        sel.value = String(v);
        sel.addEventListener("change", () => vgSetWfVal(f, sel.value));
        box.appendChild(sel);
      } else if (f.kind === "range") {
        const rng = el("input", "wp-rng"); rng.type = "range";
        if (f.min != null) rng.min = String(f.min);
        if (f.max != null) rng.max = String(f.max);
        if (f.step != null) rng.step = String(f.step);
        const num = el("input", "wp-input wp-num"); num.type = "number"; num.step = "any";
        if (f.min != null) num.min = String(f.min);
        if (f.max != null) num.max = String(f.max);
        rng.value = String(v); num.value = String(v);
        rng.addEventListener("input", () => { num.value = rng.value; });
        rng.addEventListener("change", () => vgSetWfVal(f, Number(rng.value)));
        num.addEventListener("change", () => vgSetWfVal(f, num.value === "" ? "" : Number(num.value)));
        box.append(rng, num);
      } else if (f.kind === "bool") {
        const chk = el("input", "wp-check"); chk.type = "checkbox"; chk.checked = !!v;
        chk.addEventListener("change", () => vgSetWfVal(f, chk.checked));
        box.appendChild(chk);
      } else if (f.kind === "text") {
        const inp = el("input", "wp-input"); inp.type = "text"; inp.value = String(v ?? "");
        inp.addEventListener("change", () => vgSetWfVal(f, inp.value === "" ? "" : inp.value));
        box.appendChild(inp);
      } else {
        const num = el("input", "wp-input"); num.type = "number"; num.step = "any";
        num.value = v == null ? "" : String(v);
        num.addEventListener("change", () => vgSetWfVal(f, num.value === "" ? "" : Number(num.value)));
        box.appendChild(num);
        if (f.seed) {
          const rnd = el("button", "btn-ghost confirm-back wp-rand", "随机");
          rnd.type = "button";
          rnd.addEventListener("click", () => {
            const nv = Math.floor(Math.random() * 2 ** 31);
            num.value = String(nv);
            vgSetWfVal(f, nv);
          });
          box.appendChild(rnd);
        }
      }
      return box;
    }

    function vgWfPinBtn(f, isPinned) {
      const b = el("button", "wp-pin" + (isPinned ? " is-on" : ""),
        '<span aria-hidden="true">' + (isPinned ? "★" : "☆") + "</span><span>" + (isPinned ? "已常用" : "设为常用") + "</span>");
      b.type = "button";
      b.title = isPinned ? "从常用参数移除" : "置顶到常用参数";
      b.addEventListener("click", () => {
        const ids = vgPins();
        const i = ids.indexOf(f.id);
        if (i >= 0) ids.splice(i, 1); else { ids.push(f.id); wfPinsOpen = true; }
        const map = readWfPins(); map[wfSelPath(videoComfyWorkflow)] = ids; writeWfPins(map);
        paintVideoWfSheet();
      });
      return b;
    }

    function vgWfMoveBtns(f, index, count) {
      const mk = (text, delta, dis) => {
        const b = el("button", "wp-move", text);
        b.type = "button"; b.disabled = dis; b.title = delta < 0 ? "前移" : "后移";
        b.addEventListener("click", () => {
          const ids = vgPins();
          const i = ids.indexOf(f.id), j = i + delta;
          if (i < 0 || j < 0 || j >= ids.length) return;
          ids.splice(j, 0, ids.splice(i, 1)[0]);
          const map = readWfPins(); map[wfSelPath(videoComfyWorkflow)] = ids; writeWfPins(map);
          paintVideoWfSheet();
        });
        return b;
      };
      return [mk("◀", -1, index <= 0), mk("▶", 1, index >= count - 1)];
    }

    function vgWfCell(f, extra, pinned) {
      const cell = el("div", "wp-cell");
      const cap = el("div", "wp-cap");
      cap.appendChild(el("span", "wp-label", escapeHtml(f.label)));
      const act = el("span", "wp-cap-act");
      if (extra) extra.forEach((b) => act.appendChild(b));
      act.appendChild(vgWfPinBtn(f, pinned));
      cap.appendChild(act);
      cell.append(cap, vgWfControl(f));
      return cell;
    }

    function paintVideoWfSheet() {
      if (!wfBody || wfModalOwner !== "video") return; // 弹层归 02 时别抢 #wfBody
      wfBody.replaceChildren();
      const path = wfSelPath(videoComfyWorkflow);
      if (!path) {
        wfBody.appendChild(el("span", "hint", "先选工作流。"));
        return;
      }
      const tplHit0 = wfSelHit(videoComfyWorkflow);
      if (tplHit0) {
        const trow = el("div", "wf-tpl-row");
        trow.appendChild(el("span", "hint", `模板「${tplHit0.tpl.name}」`));
        const mSel = document.createElement("select");
        mSel.className = "wp-input";
        tplHit0.tpl.modes.forEach((m, i) => {
          const o = document.createElement("option");
          o.value = String(i);
          o.textContent = m.label || `模式${i + 1}`;
          mSel.appendChild(o);
        });
        mSel.value = String(tplHit0.modeIdx);
        mSel.addEventListener("change", () => {
          const T = WF_TPL();
          const tok = T ? T.token(tplHit0.tpl.id, Number(mSel.value)) : `tpl:${tplHit0.tpl.id}@${mSel.value}`;
          if (wfCombo.hasOption(tok)) wfCombo.value = tok; // 经 wfCombo.onChange 落选 + 重播种 + 重取字段
          else { persistVideoComfyWorkflow(tok); applyTplOnSelChange(tok, wfOffVideo, WF_VIDEO_OFF_KEY, (v) => { videoComfyAuth = v; persistComfyAuth(VIDEO_AUTH_KEY, v); }); void reloadVideoWfFields(); }
          paintVideoWfSheet();
        });
        trow.appendChild(mSel);
        const editBtn = el("button", "btn-ghost btn-mini", "编辑本模板");
        editBtn.type = "button";
        editBtn.title = "打开工作流模板配置页（白名单/模式）";
        editBtn.addEventListener("click", () => {
          const wfPath = tplHit0.path || path;
          window.open(`../templates/index.html?tpl=${encodeURIComponent(tplHit0.tpl.id)}&wf=${encodeURIComponent(wfPath)}`, "_blank");
        });
        trow.appendChild(editBtn);
        wfBody.appendChild(trow);
      }
      wfBody.appendChild(vgConcurrencyRow());
      const tplHit = wfSelHit(videoComfyWorkflow);
      const visGroups = tplHit ? wfTplVisibleGroups(tplHit.mode, wfGroups) : wfGroups;
      if (visGroups.length) {
        const row = el("div", "wf-groups");
        row.appendChild(el("span", "hint", tplHit && wfGroups.some((g) => !visGroups.includes(g))
          ? "分组开关（模板白名单只显示勾选项；未显示的组按工作流文件原样）"
          : "分组开关（关掉的组不参与生成）"));
        const pills = el("div", "row");
        visGroups.forEach((name) => {
          const on = !wfCurOff.includes(name);
          const b = el("button", "btn-ghost confirm-back wp-group" + (on ? " is-active" : ""));
          b.type = "button";
          b.textContent = (on ? "启用 " : "关闭 ") + name;
          b.title = on ? "点击关闭该分组（组内节点本次生成不执行）" : "点击重新启用该分组";
          b.addEventListener("click", () => {
            const arr = (wfOffVideo[path] = Array.isArray(wfOffVideo[path]) ? wfOffVideo[path].slice() : wfCurOff.slice());
            const i = arr.indexOf(name);
            if (i >= 0) arr.splice(i, 1); else arr.push(name);
            persistWfParams(WF_VIDEO_OFF_KEY, wfOffVideo);
            void reloadVideoWfFields(true);
          });
          pills.appendChild(b);
        });
        pills.appendChild(el("button", "btn-ghost confirm-back wp-group-reset", "重置"));
        pills.lastChild.type = "button";
        pills.lastChild.title = tplHit ? "恢复模板默认 + 工作流文件自带态" : "恢复该工作流文件自带的分组启用/旁路状态";
        pills.lastChild.addEventListener("click", () => {
          delete wfOffVideo[path];
          persistWfParams(WF_VIDEO_OFF_KEY, wfOffVideo);
          void reloadVideoWfFields(true);
        });
        row.appendChild(pills);
        wfBody.appendChild(row);
      }
      if (!tplHit || (WF_TPL() && WF_TPL().authDef(tplHit.mode) != null)) {
        const rowL = el("label", "wp-auth");
        const chk = el("input", "wp-check"); chk.type = "checkbox"; chk.checked = !!videoComfyAuth;
        chk.addEventListener("change", () => { videoComfyAuth = chk.checked; persistComfyAuth(VIDEO_AUTH_KEY, chk.checked); });
        rowL.append(chk, el("span", "task-label", "以传入素材为准"), el("span", "task-hint", "清理工作流自带媒体/文本模板"));
        rowL.title = "开：清掉工作流自带的多余媒体节点与烧死的文本模板，只认本次实际传入的参考图/提示词。关：完全按工作流原样生成。";
        wfBody.appendChild(rowL);
      }
      if (!wfFields.length) {
        wfBody.appendChild(el("span", "hint", tplHit ? "模板参数白名单未选项：面板不露参数，生成按工作流原值（去模板页 ☆ 收进要改的项）" : (wfCurOff.length ? `已关 ${wfCurOff.length} 组` : "该工作流没有可覆写的参数")));
        return;
      }
      wfBody.appendChild(el("div", "wf-params-note", `共 ${wfFields.length} 项（清空即${tplHit ? "模板默认" : "工作流原值"}）` + (wfCurOff.length ? `，已关 ${wfCurOff.length} 组` : "") + (wfTplMissing.length ? `；白名单 ${wfTplMissing.length} 项当前不可见` : "")));
      const ids = vgPins();
      const pinned = ids.map((id) => wfFields.find((f) => f.id === id)).filter(Boolean);
      if (pinned.length) {
        const dg = el("details", "wp-pins");
        dg.appendChild(el("summary", null, `常用参数（${pinned.length}）`));
        const row = el("div", "wp-row wp-row--pins");
        pinned.forEach((f, i) => row.appendChild(vgWfCell(f, vgWfMoveBtns(f, i, pinned.length), true)));
        dg.appendChild(row);
        if (wfPinsOpen) dg.open = true;
        dg.addEventListener("toggle", () => { wfPinsOpen = dg.open; });
        wfBody.appendChild(dg);
      } else {
        wfBody.appendChild(el("div", "hint", "在「全部参数」点 ☆，把常用参数置顶到这里。"));
      }
      const det = el("details", "wp-all");
      det.appendChild(el("summary", null, `全部参数（${wfFields.length}）`));
      const bodyEl = el("div", "wp-row");
      wfFields.forEach((f) => bodyEl.appendChild(vgWfCell(f, null, ids.includes(f.id))));
      det.append(bodyEl);
      det.open = true; // 弹层里全部参数默认展开（行内 02 那份仍收起）
      wfBody.appendChild(det);
    }

    async function reloadVideoWfFields(silent = false) {
      const path = wfSelPath(videoComfyWorkflow);
      if (!path) { wfFields = []; wfGroups = []; wfCurOff = []; paintVideoWfSheet(); return; }
      let off;
      try { off = await resolveOffGroups(path, wfOffVideo, WF_VIDEO_OFF_KEY, wfSelHit(videoComfyWorkflow)); }
      catch (error) { if (wfNote) wfNote.textContent = "读分组失败：" + (error?.message || error); return; }
      wfCurOff = off;
      const offSig = JSON.stringify(off);
      const pathChanged = wfLoadedPath !== path;
      if (pathChanged || wfLoadedOffSig !== offSig) {
        try {
          const [fs, gm] = await Promise.all([VID.comfyWorkflowFields(path, off), VID.comfyWorkflowGroups(path)]);
          const hit = wfSelHit(videoComfyWorkflow);
          const T = WF_TPL();
          const filt = hit && T ? T.filterFields(fs, hit.mode.fields) : { list: fs, missing: [] };
          wfTplMissing = filt.missing;
          wfFields = filt.list; wfGroups = gm.groups;
          wfLoadedPath = path; wfLoadedOffSig = offSig;
          if (pathChanged) wfPinsOpen = false;
        } catch (error) {
          wfFields = []; wfGroups = [];
          if (!silent && wfNote) wfNote.textContent = "读参数失败：" + (error?.message || error);
        }
      }
      if (wfModal && !wfModal.hidden && wfModalOwner === "video") paintVideoWfSheet();
    }

    async function openVideoWfModal() {
      if (!wfModal) return;
      wfModal.hidden = false;
      wfModalOwner = "video";
      wfModalCtl = {
        clear() {
          const path = wfSelPath(videoComfyWorkflow);
          if (!path) return;
          delete wfParamsVideo[path];
          persistWfParams(WF_VIDEO_PARAMS_KEY, wfParamsVideo);
          paintVideoWfSheet();
          toast("已清除本工作流参数覆写");
        },
      };
      await reloadVideoWfFields();
      paintVideoWfSheet();
    }

    function loadVideoTransits() {
      const transits = VID.videoTransits();
      if (!transits.length) { transitCombo.setOptions([]); modelCombo.setOptions([]); modelCombo.disabled = true; return; }
      const active = transits.find((t) => t.active);
      videoApiTransit = transits.some((t) => t.id === videoApiTransit) ? videoApiTransit : (active ? active.id : transits[0].id);
      transitCombo.setOptions(transits.map((t) => ({ value: t.id, label: t.label + (t.active ? "（启用中）" : "") })));
      transitCombo.value = videoApiTransit;
      const fillModels = (id) => {
        const t = transits.find((x) => x.id === id);
        const list = (t?.models) || [];
        modelCombo.setOptions(list.length ? list.map((m) => ({ value: m, label: m })) : [{ value: "", label: "（该中转没勾选视频模型）" }]);
        modelCombo.disabled = !list.length;
        videoApiModel = list.includes(videoApiModel) ? videoApiModel : (VID.transitDefaultModel(id) || list[0] || "");
        if (modelCombo.hasOption(videoApiModel)) modelCombo.value = videoApiModel;
        persistVideoApi();
      };
      transitCombo.onChange(fillModels);
      modelCombo.onChange((m) => { videoApiModel = m; persistVideoApi(); });
      fillModels(videoApiTransit);
      apiRow._loaded = true;
    }
    let comfyLoaded = false;
    async function loadComfyWorkflows() {
      if (comfyLoaded) return;
      comfyLoaded = true;
      const cfg = VID.comfyConfig();
      if (!cfg.ready || !cfg.profile) { wfNote.textContent = (cfg.missing && cfg.missing[0]) || "ComfyUI 未配置"; return; }
      wfNote.textContent = "正在筛选出视频工作流…";
      try {
        const list = await VID.comfyVideoWorkflows(cfg.profile);
        await ensureStoryWfTpls();
        wfCombo.setOptions(wfSelOptions("video", list, videoComfyWorkflow)); // 模板项置顶（值＝token），失效自动回落清单首项
        wfCombo.onChange((p) => {
          persistVideoComfyWorkflow(p);
          applyTplOnSelChange(p, wfOffVideo, WF_VIDEO_OFF_KEY, (v) => { videoComfyAuth = v; persistComfyAuth(VIDEO_AUTH_KEY, v); });
          void reloadVideoWfFields();
        });
        const picked = wfCombo.hasOption(videoComfyWorkflow) ? videoComfyWorkflow : (list[0]?.path || "");
        videoComfyWorkflow = picked;
        if (picked) wfCombo.value = picked;
        persistVideoComfyWorkflow(picked);
        wfNote.textContent = list.length ? `已勾选的里出视频 ${list.length} 个` : "勾选的里没识别出视频工作流（末端没接 SaveVideo/VHS_VideoCombine）";
        void reloadVideoWfFields();
      } catch (error) { wfNote.textContent = "筛视频工作流失败：" + (error?.message || error); }
    }
    apiBtn.addEventListener("click", () => {
      videoBackend = "api"; persistVideoBackend();
      apiBtn.classList.add("is-active"); comfyBtn.classList.remove("is-active");
      wfRow.classList.add("is-hidden"); apiRow.classList.remove("is-hidden");
      apiActions.classList.remove("is-hidden");
      moveActions(apiActions);
      syncVoiceNotes();
      if (!apiRow._loaded) loadVideoTransits();
    });
    comfyBtn.addEventListener("click", () => {
      videoBackend = "comfy"; persistVideoBackend();
      comfyBtn.classList.add("is-active"); apiBtn.classList.remove("is-active");
      apiRow.classList.add("is-hidden"); wfRow.classList.remove("is-hidden");
      apiActions.classList.add("is-hidden");
      moveActions(comfyActions);
      syncVoiceNotes();
      loadComfyWorkflows();
    });
    if (videoBackend === "comfy") { try { loadComfyWorkflows(); } catch (e) { wfNote.textContent = "读工作流失败：" + (e?.message || e); } }
    else { try { loadVideoTransits(); } catch (e) { toast("读视频 API 中转失败：" + (e?.message || e), true); } }

    const grid = el("div", "confirm-grid");
    const cardCtx = { ep, assetItems, refsByUnit, adoptedVideo, setVideoActive, persistRefs, hasRefsRecord, voicesByUnit, exportOff,
      manual, boardFile: manual ? MANUAL_BOARD_FILE : "H3分镜.md" };
    units.forEach((u) => grid.appendChild(videoCard(u, cardCtx)));
    if (manual && !units.length) {
      grid.appendChild(el("div", "file-note", "<strong>还没有自建单元</strong>点上方「＋ 新增单元」一幕一幕来做：填标题/时长/模式/提示词即可出片，参考图、音色、批量出片与「出片」页完全一样。"));
    }
    host.appendChild(grid);

    // 回显已出片视频。
    units.forEach(async (u) => {
      const file = adoptedVideo[u.id];
      if (!file) return;
      try {
        const blob = await FS.readBlob(state.token, `${videosDir(ep.name, manual)}/${file}`);
        const card = grid.querySelector(`.video-card[data-unit-id="${CSS.escape(u.id)}"]`);
        if (card) adoptIntoVideoCard(card, ep, file, manual);
      } catch (_) { /* 读不到不回显 */ }
    });

    const toggleAll = (on) => {
      let n = 0;
      host.querySelectorAll(".video-card").forEach((card) => {
        const chk = card.querySelector(".video-check");
        if (!chk) return;
        chk.checked = on;
        if (!card.classList.contains("is-adopted")) card.classList.toggle("is-unchecked", !on);
        n++;
      });
      toast(on ? `已全部勾选（${n} 段）` : `已全部取消勾选（${n} 段）`);
    };
    selectAll.addEventListener("click", () => toggleAll(true));
    selectNone.addEventListener("click", () => toggleAll(false));
    all.addEventListener("click", () => runVideoBatch(units, ep, refsByUnit, voicesByUnit, adoptedVideo, setVideoActive, manual));
  }

  // comfy 后端走 N 路 worker（N=min(任务池机数, 用户并发上限)）；视频 API 后端保持串行。
  async function runVideoBatch(units, ep, refsByUnit, voicesByUnit, adoptedVideo, setVideoActive, manual) {
    if (!videoBackendReady()) {
      toast(videoBackend === "comfy" ? "ComfyUI 未就绪（缺已勾选的视频工作流），切「视频 API」或先去 ComfyUI 设置" : "视频 API 未就绪，先去「设置 · 视频API来源设置」", true);
      return;
    }
    const targets = units.filter((u) => {
      if (!u.prompt || adoptedVideo[u.id]) return false;
      const card = document.querySelector(`.video-card[data-unit-id="${CSS.escape(u.id)}"]`);
      const chk = card?.querySelector(".video-check");
      return chk ? chk.checked : true;
    });
    if (!targets.length) { toast("没有勾选要出片的单元（在卡上打勾）"); return; }
    videoAbort = new AbortController();
    setVideoActive(true);
    let ok = 0; let fail = 0;
    const par = videoBackend === "comfy" ? Math.max(1, Math.min(comfyPoolSize(), comfyConcurrency)) : 1;
    const queue = targets.slice();
    const worker = async () => {
      while (queue.length) {
        if (videoAbort.signal.aborted) return;
        const unit = queue.shift();
        const card = document.querySelector(`.video-card[data-unit-id="${CSS.escape(unit.id)}"]`);
        const genBtn = card?.querySelector(".video-gen");
        const setStatus = (txt, cls) => {
          if (!card) return;
          const s = card.querySelector(".confirm-status");
          if (s) s.textContent = txt;
          card.classList.remove("is-adopted", "is-generating", "is-failed");
          if (cls) card.classList.add(cls);
        };
        if (genBtn) genBtn.disabled = true;
        setStatus("出片中…", "is-generating");
        const prog = videoProgress(card);
        prog.start();
        try {
          const blob = await generateOneVideo(unit, refsByUnit[unit.id], voicesByUnit[unit.id], videoAbort.signal);
          const name = await saveVideoBlob(ep, unit.id, blob, blob.type || "video/mp4", manual);
          adoptedVideo[unit.id] = name;
          card.classList.remove("is-generating");
          card.classList.add("is-adopted");
          setStatus("已出片", "is-adopted");
          adoptIntoVideoCard(card, ep, name, manual);
          ok += 1;
          prog.stop(true);
        } catch (error) {
          card?.classList.remove("is-generating");
          prog.stop(false);
          const stopped = String(error?.message || "").startsWith("已停止");
          if (!stopped) { card?.classList.add("is-failed"); setStatus("出片失败", "is-failed"); fail += 1; }
          if (stopped) return;
        } finally {
          if (genBtn) genBtn.disabled = false;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(par, queue.length) }, worker));
    setVideoActive(false);
    videoAbort = null;
    toast(`已出片 ${ok} 段${fail ? `，${fail} 失败` : ""}${par > 1 ? `（${par} 路并发）` : ""}`);
  }

  // 单卡：单元信息 + 参考图槽（可手动改）+ 提示词折叠 + 视频缩略 + 操作。
  function videoCard(unit, ctx) {
    const { ep, assetItems, refsByUnit, adoptedVideo, setVideoActive, voicesByUnit, manual } = ctx;
    const slots = refsByUnit[unit.id] || [];
    const card = el("div", "video-card" + (adoptedVideo[unit.id] ? " is-adopted" : ""));
    card.dataset.unitId = unit.id;

    const head = el("div", "video-head");
    const check = el("input", "video-check");
    check.type = "checkbox";
    check.checked = !!unit.prompt && !adoptedVideo[unit.id];
    check.title = "勾选=参与批量出片（生成已勾缺片）；不勾就批量跳过这段。单张「出片」按钮不受影响。";
    head.appendChild(check);
    head.appendChild(el("span", "ai-id", escapeHtml(unit.id)));
    if (unit.title) head.appendChild(el("span", "ai-name", escapeHtml(unit.title)));
    head.appendChild(el("span", "video-tag", escapeHtml(String(unit.meta?.["模式"] || "reference"))));
    // 本镜秒数可改：填了＝覆盖；留空＝跟分镜「时长」；分镜也没有＝ComfyUI 用面板常用参数秒数。
    const durBox = el("label", "video-dur-box");
    durBox.title = "本镜出片秒数：改这里只影响这一镜；清空＝用分镜「时长」，分镜没有则用上方工作流面板的秒数（API 后端「跟分镜」档同样优先读这里；顶部选「固定时长」会盖过本框）";
    const durInp = el("input", "video-dur");
    durInp.type = "number"; durInp.min = "1"; durInp.step = "1";
    const durNum = parseInt(String(unit.meta?.["时长"] || "").replace(/[^\d]/g, ""), 10);
    durInp.placeholder = Number.isFinite(durNum) ? String(durNum) : "面板";
    const ov = Number(unitDurOverride[unit.id]);
    durInp.value = Number.isFinite(ov) && ov > 0 ? String(ov) : "";
    durInp.addEventListener("change", () => {
      const v = Number(durInp.value);
      if (durInp.value === "" || !Number.isFinite(v) || v <= 0) delete unitDurOverride[unit.id];
      else unitDurOverride[unit.id] = v;
      persistUnitDur();
    });
    durBox.append(durInp, el("span", "video-dur-unit", "秒"));
    head.appendChild(durBox);
    head.appendChild(el("span", "confirm-status", adoptedVideo[unit.id] ? "已出片" : unit.prompt ? "待出片" : "缺正文"));
    card.appendChild(head);
    let skippable = !!unit.prompt && !adoptedVideo[unit.id];
    check.addEventListener("change", () => { if (skippable) card.classList.toggle("is-unchecked", !check.checked); });
    if (skippable && !check.checked) card.classList.add("is-unchecked");

    const refsZone = el("div", "video-refs");
    card.appendChild(refsZone);
    // 槽位改动写回 出片参考图.md：失败只提示，不回滚界面（内存里已是新状态，下次改动会再试）。
    const saveRefs = (drop) => ctx.persistRefs(unit.id, drop).catch((e) => toast("参考图记录保存失败：" + (e?.message || e), true));
    function renderRefs() {
      refsZone.replaceChildren();
      const mode = String(unit.meta?.["模式"] || "reference").toLowerCase();
      if (mode === "base") { refsZone.appendChild(el("span", "video-refs-hint", "纯文生视频（模式 base）：不喂参考图。")); return; }
      (refsByUnit[unit.id] || []).forEach((slot, i) => {
        const chip = el("div", "video-ref-chip is-" + slot.status + (slot.exportOff ? " is-disabled" : ""));
        chip.title = `Picture ${slot.picture}${slot.charName ? " · " + slot.charName : ""}${slot.imgId ? "（" + slot.imgId + "）" : ""}｜${slot.status}${slot.fileName ? "｜" + slot.fileName : ""}${slot.exportOff ? "｜已禁用出片·不投喂（回 02 资产确认台启用出片）" : ""}`;
        if (slot.thumbUrl) { const im = el("img", "video-ref-thumb"); im.src = slot.thumbUrl; chip.appendChild(im); }
        else chip.appendChild(el("span", "video-ref-ph", slot.status === "unmatched" ? "未匹配" : slot.status === "no-adoption" ? "未出图" : "?"));
        chip.appendChild(el("span", "video-ref-label", "P" + slot.picture));
        const rm = el("button", "video-ref-rm", "×");
        rm.type = "button"; rm.title = "移除这张参考图（记进 出片参考图.md，刷新不还原）";
        rm.addEventListener("click", async () => {
          if (slot.thumbUrl && String(slot.thumbUrl).startsWith("blob:")) URL.revokeObjectURL(slot.thumbUrl);
          refsByUnit[unit.id].splice(i, 1);
          renderRefs();
          await saveRefs();
        });
        chip.appendChild(rm);
        refsZone.appendChild(chip);
      });
      const actions = el("div", "video-ref-actions");
      // 卡上「＋ 参考图」也要按模式下限拦：超了直接提示，别塞进一个静默失效的槽
      // （旧版无校验，reference 下加到第 4 张既不进推理喂图也不写 <Subject N>，表现成「加了图却没推理出来」）。
      const cap = refImageCap(mode);
      const overCap = () => {
        const withImg = (refsByUnit[unit.id] || []).filter((s) => s.dataUrl).length;
        if (withImg >= cap) { toast(`本模式最多投喂 ${cap} 张参考图，先删一张再挂`, true); return true; }
        return false;
      };
      const addBtn = el("button", "btn-ghost video-ref-add", "＋ 参考图");
      addBtn.type = "button"; addBtn.title = "从 02 已生成的资产里选，或直接传一张本地图";
      const pickCombo = comboSelect([{ value: "", label: "从资产选…" }, ...assetItems.map((a) => ({ value: a.id, label: (a.name || a.id) }))]);
      pickCombo.el.classList.add("video-ref-pick");
      pickCombo.el.hidden = true;
      pickCombo.onChange(async (id) => {
        if (!id) return;
        if (overCap()) { pickCombo.el.hidden = true; return; }
        const item = assetItems.find((a) => a.id === id);
        const pic = nextPicture(refsByUnit[unit.id]);
        const resolved = await resolveSlotFile(ep, id, (refsByUnit[unit.id]?.length || 0) + 1, pic, item?.name || "");
        (refsByUnit[unit.id] = refsByUnit[unit.id] || []).push(resolved);
        pickCombo.el.hidden = true;
        renderRefs();
        await saveRefs();
      });
      const fileInput = document.createElement("input");
      fileInput.type = "file"; fileInput.accept = "image/*"; fileInput.style.display = "none";
      fileInput.addEventListener("change", async () => {
        const file = fileInput.files?.[0];
        fileInput.value = "";
        if (!file) return;
        if (overCap()) return;
        try {
          // 本地图先落盘 assets/（LOCAL-<单元>-n.<ext>）再进槽：槽里只记文件名，刷新才能读回来。
          const name = await nextLocalRefName(ep.name, unit.id, file.type);
          await FS.writeBinary(state.token, `剧集/${ep.name}/${ASSETS_DIR}/${name}`, file, file.type);
          const n = (refsByUnit[unit.id]?.length || 0) + 1;
          const dataUrl = await GEN.downscaleToDataUrl(file, 1024, 0.8);
          (refsByUnit[unit.id] = refsByUnit[unit.id] || []).push({ order: n, picture: nextPicture(refsByUnit[unit.id]), charName: "本地", refId: name, imgId: "", fileName: name, dataUrl, blob: file, thumbUrl: URL.createObjectURL(file), status: "manual" });
          renderRefs();
          await saveRefs();
        } catch (error) { toast("图片处理失败：" + (error?.message || error), true); }
      });
      addBtn.addEventListener("click", () => { pickCombo.el.hidden = !pickCombo.el.hidden; if (!pickCombo.el.hidden) fileInput.click(); });
      actions.append(addBtn, pickCombo.el, fileInput);
      const rematch = el("button", "btn-ghost video-ref-rematch", "重新匹配");
      rematch.type = "button";
      rematch.title = "按分镜「主体映射/参考图」重算；本单元在 出片参考图.md 里的手动记录会被清掉（会先确认）";
      rematch.addEventListener("click", async () => {
        // 有手动记录才确认：清掉后删过的槽会回来、手选/手传的图会被分镜结果替换，且不可撤销。
        if (ctx.hasRefsRecord(unit.id) &&
          !window.confirm(`重新匹配 ${unit.id}？\n\n这会清掉本单元的手动参考图记录（出片参考图.md 里那一行），\n槽位改回按分镜「主体映射/参考图」重算：\n· 你删掉的槽会回来\n· 你手选/手传的图会被替换\n\n只影响这一镜，不可撤销；已落盘的图片文件不删。`)) return;
        (refsByUnit[unit.id] || []).forEach((s) => s.thumbUrl && String(s.thumbUrl).startsWith("blob:") && URL.revokeObjectURL(s.thumbUrl));
        refsByUnit[unit.id] = await resolveUnitReferences(unit, assetItems, ep, ctx.exportOff);
        renderRefs();
        await saveRefs(true); // 清掉本单元手动记录，回到「按分镜自动匹配」
      });
      actions.appendChild(rematch);
      refsZone.appendChild(actions);
    }
    renderRefs();

    // 本镜音色行（纯展示，改绑去 02）：多角色全注入，>3 段提示只喂前 3；
    // API 后端没有音频入参位，绑了也注不进去——直接把话说到卡面上。
    const voiceInfo = (voicesByUnit || {})[unit.id];
    if (voiceInfo && voiceInfo.voices.length) {
      const vrow = el("div", "video-voice-row");
      voiceInfo.voices.forEach((v) => {
        const chip = el("span", "video-voice-chip");
        const shown = v.audioFile ? `🎵 ${v.name} · ${v.audioFile}` : `🎙 ${v.name} · ${v.voiceId}`;
        chip.textContent = shown;
        // 卡窄时 chip 文本会被 ellipsis 截断，悬浮先给整行原文，再补来源说明。
        chip.title = shown + "\n" + (v.audioFile
          ? `参考音色 ${v.audioFile}：ComfyUI 出片时喂进工作流音频槽（跟随 02 人物卡绑定，改绑去 02）`
          : `voice_id ${v.voiceId}：配音备注，暂不参与生成`);
        vrow.appendChild(chip);
      });
      if (voiceInfo.overflow > 0) {
        const more = el("span", "video-voice-more", `另有 ${voiceInfo.overflow} 段超出音频槽上限，不会注入`);
        vrow.appendChild(more);
      }
      // 注记常渲染，随后端切换同步显隐（切换只改行显隐、不重建卡片，故两处 handler 里也要刷）。
      const apiNote = el("span", "video-voice-api-note", "音色仅 ComfyUI 后端生效，本次未注入");
      apiNote.hidden = videoBackend === "comfy";
      vrow.appendChild(apiNote);
      card.appendChild(vrow);
    }

    const thumb = el("div", "video-thumb");
    thumb.appendChild(el("span", "confirm-plus", "+"));
    const thumbWrap = el("div", "video-thumb-wrap");
    const vprog = el("div", "video-progress");
    vprog.append(el("div", "vp-track", '<div class="vp-fill"></div>'), el("span", "vp-txt", "0%"));
    thumbWrap.append(thumb, vprog); // 进度条浮层独立于 thumb，重出片替换视频时不被清掉
    card.appendChild(thumbWrap);

    const acts = el("div", "confirm-actions");
    const genBtn = el("button", "btn-primary video-gen", "出片");
    genBtn.type = "button";
    if (!unit.prompt) {
      genBtn.disabled = true; genBtn.textContent = "缺正文";
      genBtn.title = manual ? "该单元还没填提示词正文，点「提示词」写一段（英文段就是出片投喂的内容）" : "该单元没有 H3 提示词正文，去「剧本转分镜」补";
    }
    const promptBtn = el("button", "btn-ghost video-prompt-btn", "提示词");
    promptBtn.type = "button";
    promptBtn.title = manual
      ? "左英文右中文对照，可直接编辑并写回 手动分镜.md；实际投喂的是英文段。没正文时也在这里补。"
      : "左英文右中文对照查看；实际投喂的是英文段";
    const prevBtn = el("button", "btn-ghost video-preview", "预览");
    prevBtn.type = "button";
    const delBtn = el("button", "btn-ghost btn-danger video-del", manual ? "删除本幕" : "删除");
    delBtn.type = "button";
    delBtn.title = manual
      ? "删掉这一整幕：从 手动分镜.md 切掉该单元块 + 删 videos/ 里该 ID 全部视频，不可恢复。"
      : "删掉本单元已出/采用的视频文件（videos/ 里该 ID 全部版本），卡片回到「待出片」。不动 H3分镜.md。";
    // 逐镜「存后删除原文件」：默认开（跟随全局默认值），改了就记进逐镜覆写表。
    const toLabel = el("label", "video-takeover-box");
    const toChk = el("input", "video-takeover"); toChk.type = "checkbox"; toChk.checked = takeoverOnFor(unit.id);
    toChk.addEventListener("change", () => {
      if (toChk.checked === comfyTakeoverVideo) delete unitTakeover[unit.id]; // 回到默认＝删覆写，不留冗余
      else unitTakeover[unit.id] = toChk.checked ? 1 : 0;
      persistUnitTakeover();
    });
    toLabel.append(toChk, el("span", "video-takeover-name", "存后删除原文件"), el("span", "video-takeover-hint", "（删 ComfyUI 原件）"));
    toLabel.title = "开：本镜视频成功存进项目后，直接删除 ComfyUI 输出目录里的原文件（项目已存一份，不再留双份；删除不可还原）。关：两边都留。";
    acts.append(genBtn, promptBtn, prevBtn, delBtn, toLabel);
    card.appendChild(acts);
    // 手动卡没正文也要能点开弹窗补写；出片卡没正文＝无源可补，禁用。
    promptBtn.addEventListener("click", () => openPromptModal(unit, ctx));
    if (!unit.prompt && !manual) promptBtn.disabled = true;

    const setStatus = (txt, cls) => {
      const s = card.querySelector(".confirm-status");
      if (s) s.textContent = txt;
      card.classList.remove("is-adopted", "is-generating", "is-failed");
      if (cls) card.classList.add(cls);
    };
    // 卡面状态在建卡时算死，弹窗里补/改正文后必须就地重算（缺正文↔待出片、出片按钮、勾选态）。
    // 不能 loadView 整板：会重建其它正在出片的卡（同 02 编辑弹框那个坑）。
    let hadPrompt = !!String(unit.prompt || "").trim();
    const syncState = () => {
      const has = !!String(unit.prompt || "").trim();
      if (!adoptedVideo[unit.id]) setStatus(has ? "待出片" : "缺正文", "");
      genBtn.disabled = !has;
      genBtn.textContent = has ? "出片" : "缺正文";
      if (!has) genBtn.title = manual
        ? "该单元还没填提示词正文，点「提示词」写一段（英文段就是出片投喂的内容）"
        : "该单元没有 H3 提示词正文，去「剧本转分镜」补";
      if (!manual) promptBtn.disabled = !has;
      // 只在「缺正文→有正文」时补勾（新幕该参与批量）；已有正文的微调不碰勾选（尊重用户取消）。
      skippable = has && !adoptedVideo[unit.id];
      if (skippable && !hadPrompt) check.checked = true;
      hadPrompt = has;
      card.classList.toggle("is-unchecked", skippable && !check.checked);
    };
    card._syncState = syncState;
    thumb.addEventListener("click", () => previewCardVideo(card, unit));
    prevBtn.addEventListener("click", () => previewCardVideo(card, unit));

    delBtn.addEventListener("click", async () => {
      const names = await listUnitVideos(ep.name, unit.id, manual);
      if (manual) {
        // 自建幕＝整幕删掉：手动分镜.md 切块 + videos 全删，删完重渲（卡片消失）。
        if (!window.confirm(`删除 ${unit.id}${unit.title ? " · " + unit.title : ""}？\n\n· 从 手动分镜.md 切掉这一整幕（提示词正文一并没了）\n· 已出视频 ${names.length} 个文件一并删除\n\n磁盘真删、不可恢复。`)) return;
        delBtn.disabled = true;
        try {
          await removeManualUnit(ep.name, unit.id);
          if (names.length) await removeUnitVideos(ep.name, unit.id, manual);
          const v = card.querySelector(".video-thumb video");
          if (v && String(v.src).startsWith("blob:")) URL.revokeObjectURL(v.src);
          const host = document.querySelector(".view-host");
          if (host) await loadView(host);
          toast(`已删除 ${unit.id}`);
        } catch (error) { toast("删除失败：" + (error?.message || error), true); delBtn.disabled = false; }
        return;
      }
      if (!names.length) { toast(`${unit.id} 没有已出的视频可删`); return; }
      if (!window.confirm(`删除 ${unit.id} 已出的视频（${names.length} 个文件）？\n磁盘真删、不可恢复；分镜正文保留，可重新出片。`)) return;
      delBtn.disabled = true;
      try {
        await removeUnitVideos(ep.name, unit.id, manual);
        delete adoptedVideo[unit.id];
        const v = card.querySelector(".video-thumb video");
        if (v && String(v.src).startsWith("blob:")) URL.revokeObjectURL(v.src);
        card.querySelector(".video-thumb").replaceChildren(el("span", "confirm-plus", "+"));
        card.classList.remove("is-adopted", "is-failed");
        setStatus(unit.prompt ? "待出片" : "缺正文", "");
        skippable = !!unit.prompt;
        if (skippable) { check.checked = true; card.classList.remove("is-unchecked"); }
        toast(`已删除 ${unit.id} 的 ${names.length} 个视频文件`);
      } catch (error) { toast("删除失败：" + (error?.message || error), true); }
      finally { delBtn.disabled = false; }
    });

    genBtn.addEventListener("click", async () => {
      if (!unit.prompt) return;
      if (!videoBackendReady()) {
        setStatus(videoBackend === "comfy" ? "缺 ComfyUI" : "缺视频 API", "is-failed");
        toast(videoBackend === "comfy" ? "ComfyUI 未就绪：选视频工作流或切「视频 API」" : "视频 API 未就绪，先去「设置 · 视频API来源设置」", true);
        return;
      }
      const ctrl = new AbortController();
      card._genAbort = ctrl;
      genBtn.disabled = true;
      setStatus("出片中…", "is-generating");
      setVideoActive(true);
      const prog = videoProgress(card);
      prog.start();
      try {
        const blob = await generateOneVideo(unit, refsByUnit[unit.id], (voicesByUnit || {})[unit.id], ctrl.signal);
        const name = await saveVideoBlob(ep, unit.id, blob, blob.type || "video/mp4", manual);
        adoptedVideo[unit.id] = name;
        card.classList.remove("is-generating");
        card.classList.add("is-adopted");
        setStatus("已出片", "is-adopted");
        adoptIntoVideoCard(card, ep, name, manual);
        prog.stop(true);
        toast(`已出片并采用 ${unit.id}`);
      } catch (error) {
        card.classList.remove("is-generating");
        prog.stop(false);
        const stopped = String(error?.message || "").startsWith("已停止");
        if (!stopped) card.classList.add("is-failed");
        setStatus(stopped ? "已停止" : "出片失败", stopped ? "is-adopted" : "is-failed");
        if (!stopped) toast("出片失败：" + (error?.message || error), true);
      } finally {
        genBtn.disabled = false;
        card._genAbort = null;
        setVideoActive(false);
      }
    });

    return card;
  }

  function adoptIntoVideoCard(card, ep, fileName, manual) {
    FS.readBlob(state.token, `${videosDir(ep.name, manual)}/${fileName}`)
      .then((blob) => {
        const wrap = card.querySelector(".video-thumb");
        const old = wrap.querySelector("video");
        if (old && String(old.src).startsWith("blob:")) URL.revokeObjectURL(old.src);
        wrap.replaceChildren();
        const v = el("video", "confirm-thumb");
        v.src = URL.createObjectURL(blob);
        v.muted = true; v.loop = true; v.playsInline = true;
        wrap.appendChild(v);
      })
      .catch(() => {});
  }

  function previewCardVideo(card, unit) {
    const v = card.querySelector(".video-thumb video");
    if (v && v.src) { openVideoPreview(v.src, unit.id + (unit.title ? " · " + unit.title : "")); return; }
    toast("这段还没有视频，先「出片」再预览", true);
  }

  let videoPreviewOverlay = null;
  function closeVideoPreview() {
    if (!videoPreviewOverlay) return;
    const overlay = videoPreviewOverlay;
    videoPreviewOverlay = null;
    overlay._onKey && document.removeEventListener("keydown", overlay._onKey);
    // 预览只是借用卡片缩略 video 的 blob URL，不在此 revoke（否则第二次预览失效）；
    // 卡片 URL 由 adoptIntoVideoCard 替换前、删除按钮各自回收。
    overlay.remove();
  }
  function openVideoPreview(src, title) {
    closeVideoPreview();
    const overlay = el("div", "confirm-preview-overlay");
    const close = el("button", "btn-ghost confirm-preview-close", "✕ 关闭");
    close.type = "button";
    if (title) overlay.appendChild(el("div", "confirm-preview-cap", escapeHtml(title)));
    const v = el("video", "confirm-preview-video");
    v.src = src; v.controls = true; v.autoplay = true; v.loop = true;
    overlay.append(v, close);
    const onKey = (e) => { if (e.key === "Escape") closeVideoPreview(); };
    overlay._onKey = onKey;
    document.addEventListener("keydown", onKey);
    overlay.addEventListener("click", (e) => { if (e.target === overlay) closeVideoPreview(); });
    close.addEventListener("click", closeVideoPreview);
    videoPreviewOverlay = overlay;
    document.body.appendChild(overlay);
  }

  // 提示词弹窗：左英文（投喂这段，可编辑）、右中文对照（可编辑）。除手工改外，
  // 可在「重新推理」区临时附图 + 写需求 → 只重写这一单元的正文块（不动参考图槽/绑定表），
  // 结果即时写回内存（出片投喂生效）并写回 H3分镜.md 本单元（刷新不丢，其余单元字节不变）。
  let promptModalOverlay = null;
  let activePromptInferCtrl = null; // 重推理单飞（同一时刻只允许一卡，关框即中止）
  function closePromptModal() {
    if (!promptModalOverlay) return;
    const overlay = promptModalOverlay;
    promptModalOverlay = null;
    overlay._onKey && document.removeEventListener("keydown", overlay._onKey);
    overlay._cleanup && overlay._cleanup();
    overlay.remove();
  }
  // 只改当前单元块并写回目标分镜文件（默认 H3分镜.md，手动出片传 手动分镜.md）：
  // 重读最新全文 → replaceH3UnitBody → parseH3 校验 → 写盘 → rescan。en/zh 空＝该块不动。
  // 目标文件必须参数化：手动卡若写死 H3分镜.md 会污染主分镜（唯一会写错文件的地方）。
  async function writeBackH3Unit(unitId, en, zh, fileName) {
    const ep = currentEpisode();
    if (!ep) throw new Error("没有选中剧集");
    const rel = `剧集/${ep.name}/${fileName || "H3分镜.md"}`;
    const oldText = (await FS.readText(state.token, rel)).text;
    const next = RENDER.replaceH3UnitBody(oldText, unitId, { prompt: en, contrast: zh });
    const before = RENDER.parseH3(oldText).units.length;
    const parsed = RENDER.parseH3(next);
    if (parsed.units.length < before) throw new Error("写回后单元数变少，已放弃写入");
    const hit = parsed.units.find((u) => u.id === unitId);
    if (en && hit && !hit.prompt.trim()) throw new Error("写回后该单元仍解析不出正文，已放弃写入");
    await FS.writeText(state.token, rel, next);
    await rescanEpisodeFiles(ep.name);
    return true;
  }
  function openPromptModal(unit, ctx) {
    closePromptModal();
    const ep = (ctx && ctx.ep) || currentEpisode();
    // 写盘目标文件：手动出片＝手动分镜.md，出片＝H3分镜.md（缺省按老路走 H3分镜.md）。
    const boardFile = (ctx && ctx.boardFile) || "H3分镜.md";
    const slotsAll = (ctx && ctx.refsByUnit && ctx.refsByUnit[unit.id]) || [];
    const voiceInfo = (ctx && ctx.voicesByUnit && ctx.voicesByUnit[unit.id]) || null;
    const MAX_EXTRA = 6;
    const MAX_EXTRA_B64 = 3.5 * 1024 * 1024;
    const extraImgs = []; // { name, dataUrl, chip }
    const totalExtra = () => extraImgs.reduce((s, im) => s + im.dataUrl.length, 0);
    // 框内改动记基线：与基线不一致＝dirty，「保存」/推理写回后更新基线，关框时仍有 dirty 补写一次
    // （新建空幕→弹窗粘贴→直接关框也要落盘，否则卡面永远「缺正文」）。
    let syncedEn = unit.prompt, syncedZh = unit.contrast || "";
    const markSynced = () => { syncedEn = en.value; syncedZh = zh.value; };
    // 写回后就地刷卡面（缺正文↔待出片、出片按钮）：不整板重渲，别的在跑的卡不受扰。
    const syncCard = () => document.querySelector(`.video-card[data-unit-id="${CSS.escape(unit.id)}"]`)?._syncState?.();

    const overlay = el("div", "confirm-preview-overlay");
    const box = el("div", "prompt-modal");
    const head = el("div", "prompt-modal-head");
    head.appendChild(el("strong", null, escapeHtml(unit.id) + (unit.title ? " · " + escapeHtml(unit.title) : "")));
    const close = el("button", "btn-ghost prompt-modal-close", "✕ 关闭");
    close.type = "button";
    head.appendChild(close);
    box.appendChild(head);

    const cols = el("div", "prompt-modal-cols");
    const left = el("div", "prompt-col");
    const leftHead = el("div", "prompt-col-head");
    leftHead.innerHTML = "<b>英文（投喂这段 · 可直接改）</b>";
    const copyBtn = el("button", "btn-ghost prompt-copy", "复制");
    copyBtn.type = "button";
    leftHead.appendChild(copyBtn);
    const en = document.createElement("textarea");
    en.className = "prompt-col-text";
    en.value = unit.prompt;
    en.spellcheck = false;
    en.addEventListener("input", () => { unit.prompt = en.value; });
    copyBtn.addEventListener("click", () => copyText(en.value, copyBtn));
    left.append(leftHead, en);
    const right = el("div", "prompt-col");
    const rightHead = el("div", "prompt-col-head");
    rightHead.innerHTML = "<b>中文对照（可直接改）</b>";
    const copyZh = el("button", "btn-ghost prompt-copy", "复制");
    copyZh.type = "button";
    rightHead.appendChild(copyZh);
    const zh = document.createElement("textarea");
    zh.className = "prompt-col-text is-zh";
    zh.value = unit.contrast || "";
    zh.spellcheck = false;
    zh.placeholder = "（本单元没有中文对照块，可留空）";
    zh.addEventListener("input", () => { unit.contrast = zh.value; });
    copyZh.addEventListener("click", () => copyText(zh.value, copyZh));
    right.append(rightHead, zh);
    cols.append(left, right);
    box.appendChild(cols);

    // —— 重新推理区（仅本卡）——
    const extra = el("div", "prompt-extra");

    const imgRow = el("div", "prompt-imgrow");
    imgRow.appendChild(el("span", "prompt-extra-label", "附图（卡片 P 挂图已自动带上；这里加的多看一眼，点图下「挂」才真挂进本单元参考图）"));
    const pickBtn = el("button", "btn-ghost prompt-img-add", "＋ 传本地图");
    pickBtn.type = "button";
    pickBtn.title = "上传一张构图/站位/光线参考；只喂给模型帮助重写，不进 出片参考图.md、不出片时不投喂。需所选文本模型支持视觉。";
    const fileInput = document.createElement("input");
    fileInput.type = "file"; fileInput.accept = "image/*"; fileInput.style.display = "none";
    const assetCombo = comboSelect([{ value: "", label: "或从资产选…" }, ...(((ctx && ctx.assetItems) || []).map((a) => ({ value: a.id, label: (a.name || a.id) })))]);
    assetCombo.el.classList.add("prompt-asset-pick");
    const imgsHost = el("div", "task-imgs");
    // 附图「挂为参考图」：写进本单元挂图槽 + 出片参考图.md（与卡上「＋ 参考图」同一口径），
    // 于是它拿到 <Picture N> 编号、出片真的投喂。上限按模式截断（见 refImageCap：reference 最多 9 张）。
    const capNow = refImageCap(unit.meta?.["模式"]);
    const dataUrlToBlob = (du) => {
      const m = /^data:([^;]+);base64,(.*)$/.exec(du) || [];
      const bin = atob(m[2] || "");
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      return new Blob([bytes], { type: m[1] || "image/png" });
    };
    async function attachAsRef(im) {
      if (im.attached) { toast("这张已经挂上了", true); return; }
      if (!ctx || !ctx.refsByUnit || !ctx.persistRefs) { toast("缺少本单元挂图上下文，去卡片上加", true); return; }
      const slots = ctx.refsByUnit[unit.id] || (ctx.refsByUnit[unit.id] = slotsAll);
      const withImg = slots.filter((s) => s.dataUrl);
      if (!capNow) { toast("本单元是 base 模式（纯文生视频），不挂参考图；要挂图先把分镜模式改成 reference/首帧类", true); return; }
      if (withImg.length >= capNow) { toast(`本模式最多投喂 ${capNow} 张参考图，先在卡片上删一张`, true); return; }
      const n = slots.length + 1;
      let slot;
      if (im.assetId) {
        if (slots.some((s) => String(s.imgId || s.refId || "").toUpperCase() === String(im.assetId).toUpperCase())) { toast("该资产已在本单元挂图里", true); return; }
        slot = await resolveSlotFile(ep, im.assetId, n, nextPicture(slots), im.name || "");
        if (!slot.dataUrl) { toast("该资产没有已采用图，先回 02 出图", true); return; }
      } else {
        const blob = im.blob || dataUrlToBlob(im.dataUrl);
        const name = await nextLocalRefName(ep.name, unit.id, blob.type);
        await FS.writeBinary(state.token, `剧集/${ep.name}/${ASSETS_DIR}/${name}`, blob, blob.type);
        slot = { order: n, picture: nextPicture(slots), charName: im.name || "本地", refId: name, imgId: "", fileName: name, dataUrl: im.dataUrl, blob, thumbUrl: URL.createObjectURL(blob), status: "manual" };
      }
      slots.push(slot);
      await ctx.persistRefs(unit.id);
      // 挂图要 loadView 重建卡片（unit 脱离渲染列表），先把框内文本落盘再重建，手工改动不丢。
      await writeBackH3Unit(unit.id, en.value.trim(), zh.value.trim(), boardFile).catch(() => {});
      markSynced();
      im.attached = true;
      if (im.attachBtn) { im.attachBtn.textContent = "已挂"; im.attachBtn.disabled = true; }
      const host = document.querySelector(".view-host");
      if (host) await loadView(host);
      toast(`已挂为 <Picture ${slot.picture}>，出片会投喂；再点「重新推理」即可写进正文`);
    }
    function removeImg(im) {
      const i = extraImgs.indexOf(im);
      if (i >= 0) extraImgs.splice(i, 1);
      im.chip.remove();
    }
    function pushImg(name, dataUrl, opt) {
      if (extraImgs.length >= MAX_EXTRA) { toast(`最多 ${MAX_EXTRA} 张附图，多余的已忽略`, true); return; }
      if (totalExtra() + dataUrl.length > MAX_EXTRA_B64) { toast("附图总量接近上限（约 3.5MB），这张未加入", true); return; }
      const chip = el("div", "task-img-chip");
      const thumb = el("img"); thumb.src = dataUrl; thumb.alt = name; thumb.title = name;
      const del = el("button", "task-img-del", "×"); del.type = "button"; del.title = "移除";
      const im = { name, dataUrl, chip, assetId: (opt && opt.assetId) || "", blob: (opt && opt.blob) || null, attached: false };
      del.addEventListener("click", () => removeImg(im));
      const attachBtn = el("button", "task-img-attach", "挂"); attachBtn.type = "button";
      attachBtn.title = "挂为本单元参考图（写进 出片参考图.md、拿到 <Picture N> 编号、出片真的投喂）；不点就只是本次推理看一眼";
      attachBtn.addEventListener("click", () => attachAsRef(im).catch((e) => toast("挂参考图失败：" + (e?.message || e), true)));
      im.attachBtn = attachBtn;
      chip.append(thumb, del, attachBtn);
      im.chip = chip;
      imgsHost.appendChild(chip);
      extraImgs.push(im);
    }
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      if (!file) return;
      try { pushImg(file.name, await GEN.downscaleToDataUrl(file, 1024, 0.8), { blob: file }); }
      catch (error) { toast("图片处理失败：" + (error?.message || error), true); }
    });
    pickBtn.addEventListener("click", () => fileInput.click());
    assetCombo.onChange(async (id) => {
      assetCombo.value = "";
      if (!id) return;
      const item = ((ctx && ctx.assetItems) || []).find((a) => a.id === id);
      try {
        const slot = await resolveSlotFile(ep, id, 1, 1, (item && item.name) || "");
        if (slot.thumbUrl && String(slot.thumbUrl).startsWith("blob:")) URL.revokeObjectURL(slot.thumbUrl);
        if (!slot.dataUrl) { toast("该资产还没有已采用图，先回 02 出图", true); return; }
        pushImg(slot.charName || id, slot.dataUrl, { assetId: id });
      } catch (error) { toast("读取资产图失败：" + (error?.message || error), true); }
    });
    imgRow.append(pickBtn, assetCombo.el, fileInput);
    extra.appendChild(imgRow);
    extra.appendChild(imgsHost);

    // 本单元已绑音色（只读展示；音频不单独上传——文本通道没有音频入参，改绑去 02）
    if (voiceInfo && voiceInfo.voices.length) {
      const vrow = el("div", "prompt-voice-line");
      vrow.appendChild(el("span", "prompt-extra-label", "本单元已绑音色（供模型写 <Audio>，改绑去 02）"));
      voiceInfo.voices.forEach((v) => {
        const chip = el("span", "video-voice-chip");
        const shown = v.audioFile ? `🎵 ${v.name} · ${v.audioFile}` : `🎙 ${v.name} · ${v.voiceId}`;
        chip.textContent = shown;
        chip.title = shown + (v.audioFile ? "｜参考音色文件，ComfyUI 出片喂进音频槽" : "｜voice_id 配音备注，暂不参与生成");
        vrow.appendChild(chip);
      });
      extra.appendChild(vrow);
    }

    // —— 本卡模式：空正文默认「生成全新」，有正文默认「微调现稿」，可手动切 ——
    const INFER_MODES = [
      { id: "generate", label: "生成全新", hint: "按挂图+附图+下面描述，从零写一份完整正文（有现稿会被覆盖）" },
      { id: "refine", label: "微调现稿", hint: "以左侧现稿为底稿做最小修改，未被要求处逐字保留" },
    ];
    let inferMode = (unit.prompt || "").trim() ? "refine" : "generate";
    const modeRow = el("div", "prompt-mode-row");
    const modeBtns = INFER_MODES.map((m) => {
      const b = el("button", "task-mode-chip" + (m.id === inferMode ? " is-active" : ""), m.label);
      b.type = "button"; b.title = m.hint;
      b.addEventListener("click", () => { inferMode = m.id; syncModeUI(); });
      return b;
    });
    modeRow.append(el("span", "prompt-extra-label", "本卡模式"), ...modeBtns);
    extra.appendChild(modeRow);

    // 骨架下拉（与生成卡同口径）：只列 H3 相关内置（整篇/续写）+ 用户自定义模板。
    // 出片 tab 与手动出片共用上方「出片设置」的提示词骨架（全局选择）；弹窗里只在手动出片给下拉。
    const H3_TPL_IDS = new Set(["builtin-h3-storyboard", "builtin-h3-continue"]);
    const tplOpts = (GEN ? GEN.templates() : [])
      .filter((t) => !t.builtin || H3_TPL_IDS.has(t.id))
      .map((t) => ({ value: t.id, label: t.builtin ? t.name : t.name + "（自定义）" }));
    let tplSel = null;
    if (ctx && ctx.manual && tplOpts.length) {
      const tplRow = el("div", "prompt-mode-row");
      tplRow.appendChild(el("span", "prompt-extra-label", "骨架"));
      tplSel = comboSelect(tplOpts);
      if (tplSel.hasOption(videoSkeletonId)) tplSel.value = videoSkeletonId;
      tplSel.el.title = "生成/微调时当 system 的写法骨架。默认跟随上方「出片设置」的提示词骨架，这里可单独换。";
      tplRow.appendChild(tplSel.el);
      extra.appendChild(tplRow);
    }

    const req = document.createElement("textarea");
    req.className = "prompt-req";
    req.rows = 2;
    req.spellcheck = false;
    extra.appendChild(req);

    const inferRow = el("div", "prompt-infer-row");
    const inferBtn = el("button", "btn-primary prompt-infer", "重新推理");
    inferBtn.type = "button";
    const stopBtn = el("button", "btn-ghost btn-danger prompt-stop", "停止");
    stopBtn.type = "button";
    stopBtn.hidden = true;
    const saveBtn = el("button", "btn-ghost prompt-save", "保存到分镜.md");
    saveBtn.type = "button";
    saveBtn.title = `把手工修改的英文/中文写回 ${boardFile} 本单元（生成/微调成功后已自动写回，无需再点）。`;
    const inferNote = el("span", "prompt-infer-note", "");
    const inferSpin = el("span", "spin prompt-infer-spin");
    inferSpin.hidden = true;
    inferRow.append(inferBtn, stopBtn, saveBtn, inferSpin, inferNote);
    extra.appendChild(inferRow);
    box.appendChild(extra);

    // 模式驱动的文案集中在这里：切模式/开关框都调 syncModeUI，避免多处写死「微调」口径。
    const REQ_PH = {
      generate: "这幕要拍什么：场景、人物在做什么、镜头运动、光线氛围、台词（逐字给出就照抄进正文）。挂图/附图会自动作为 <Picture N> 依据。",
      refine: "重新推理诉求，例：上一镜借了走廊站位图，本镜改成客厅近景、人物由右向左走位、删掉越界的 <Picture 4>，台词不动。留空也行＝只做素材对账式硬性纠偏（越界 <Picture N>、素材被删/换用途后悬空的 <Subject N> 环境条目、图里明显没有的画面），其余逐字不动。",
    };
    const INFER_BTN_TXT = { generate: "生成提示词", refine: "重新推理" };
    const INFER_BTN_TITLE = {
      generate: "按挂图+附图+已绑音色+下面的描述，从零生成这一幕的完整英文正文与中文对照（现稿会被覆盖）。需所选文本模型支持视觉。",
      refine: "以框内现稿为底稿，按附图+本单元挂图+已绑音色+上面的诉求做最小修改（未被要求的地方逐字保留；只影响这张卡）。需所选文本模型支持视觉。",
    };
    function syncModeUI() {
      modeBtns.forEach((b, i) => b.classList.toggle("is-active", INFER_MODES[i].id === inferMode));
      req.placeholder = REQ_PH[inferMode];
      inferBtn.textContent = INFER_BTN_TXT[inferMode];
      inferBtn.title = INFER_BTN_TITLE[inferMode];
      inferNote.textContent = inferMode === "generate"
        ? "从零生成整幕正文（会覆盖现稿）；附图与描述只本次有效。"
        : "以左侧现稿为底稿微调，只改这一张卡；附图与诉求仅本次有效。";
    }
    syncModeUI();

    box.appendChild(el("div", "prompt-modal-note", "出片投喂的就是左侧英文段；改动即时生效，写回后刷新不丢。"));
    overlay.appendChild(box);

    async function runInfer() {
      if (activePromptInferCtrl) return;
      if (!GEN) { toast("生成层未加载", true); return; }
      const info = GEN.previewConfig();
      if (!info.ready) { toast("文本 API 未就绪：" + (info.missing[0] || "") + "（重推理要用支持视觉的文本模型）", true); return; }
      const reqText = req.value.trim();
      // 骨架：手动出片弹窗有下拉（默认续写版），出片弹窗无下拉＝固定续写版（旧行为）。
      const tpl = GEN.templateById(tplSel ? tplSel.value : videoSkeletonId);
      if (!tpl) { toast("骨架模板缺失", true); return; }
      // 读最新分镜文件切本单元块，只取元数据行；正文底稿用框内当前内容（含未保存的手工改动）。
      // 生成模式＝从零写，元数据块只是参考：读不到文件/找不到块都不拦（新幕可能还没落盘）。
      const isGen = inferMode === "generate";
      let block = "", oldText;
      try {
        oldText = (await FS.readText(state.token, `剧集/${ep.name}/${boardFile}`)).text;
        const esc = unit.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const i = oldText.search(new RegExp("^##\\s+" + esc + "\\b", "m"));
        if (i < 0) { if (!isGen) { toast("文件里找不到该单元", true); return; } }
        else {
          const n = oldText.slice(i + 1).search(/^##\s+H3-UNIT-/m);
          block = oldText.slice(i, n < 0 ? oldText.length : i + 1 + n).replace(/\s+$/, "")
            .replace(/```[a-zA-Z]*\r?\n[\s\S]*?```/g, "（正文见下方现稿）");
        }
      } catch (error) {
        if (!isGen) { toast("读取失败：" + (error?.message || error), true); return; }
      }

      // 接戏锚点：生成新幕时带上「前面 2 个单元」的尾部，让新第 1 刀承接上一幕结束的姿态/状态。
      // 续写新幕＝当前 id 还没落盘，h3PrevUnitsTail 退取文件最后 2 单元；首幕无前文则空。微调模式不需要。
      const prevTail = isGen ? h3PrevUnitsTail(oldText, unit.id, 2) : "";

      // 本单元真实挂图（<Picture N> 顺序，与喂图严格同源）。
      const mode = String(unit.meta?.["模式"] || "reference").toLowerCase();
      const cap = refImageCap(mode);
      const real = slotsAll.filter((s) => s.dataUrl).slice().sort((a, b) => a.order - b.order).slice(0, cap);
      const realList = real.length
        ? real.map((s, k) => `<Picture ${k + 1}> = ${s.charName || s.imgId || "参考图"}${s.imgId ? "（" + s.imgId + "）" : ""}`
          + (Number(s.picture) && Number(s.picture) !== k + 1 ? `｜卡片标 P${s.picture}，以本行 <Picture ${k + 1}> 为准` : "")).join("\n")
        : "（本单元无挂图：base 模式或图未出——正文不要写 <Picture N>，纯文字描述）";
      // 现稿里每条 <Subject N> 定义行 + 它实际引用的图号：对账规则逐条点名，
      // 不靠关键词猜「哪条是环境条目」（写法太多样，`studio apartment` 这类会漏）。
      const subjectLines = String(en.value || "").split(/\r?\n/)
        .map((ln) => ln.trim())
        .filter((ln) => /^<Subject\s+\d+>/i.test(ln)
          && !/stays silent|does not speak|always uses one fixed voice|voice-timbre/i.test(ln))
        .map((ln) => {
          const pics = [...ln.matchAll(/<Picture\s+(\d+)/gi)].map((m) => Number(m[1]));
          const bad = pics.filter((p) => p > real.length);
          const tag = (arr) => arr.map((p) => `<Picture ${p}>`).join("、");
          return "- `" + ln.slice(0, 90) + (ln.length > 90 ? "…" : "") + "`"
            + (bad.length ? ` → 引用 ${tag(bad)}｜越界（只有 ${real.length} 张图）`
              : pics.length ? ` → 引用 ${tag(pics)}`
              : " → 未引用任何 <Picture N>（纯文字定义，或素材已删的悬空条目）");
        });
      const ids = real.map((s) => s.imgId).filter(Boolean);

      // 外观锚：本单元涉及的角色/场景，从《视觉设定.md》逐字挑出来喂给模型（仅「生成全新」档）。
      // 匹配源＝单元标题 + 元数据块（含主体映射 IMG-ID）+ 实际挂图名 + 创作者描述。
      // 微调档不喂：它以现稿为锚，喂视觉设定反而诱发擅自重写外观。
      const visualAnchor = isGen
        ? await h3VisualAnchorBlock(ep.name, [unit.title, block, realList, reqText].filter(Boolean).join("\n"))
        : "";

      // 两种模式共用「写作纪律」：Picture 不越界、Subject/Audio 编号连续、同一张图只属一个主体。
      // 差别在开头一句——生成＝从零写整幕；微调＝以现稿为底稿最小改。
      const writeDiscipline = "【写作纪律（硬性）】\n"
        + `① 正文引用的最大 <Picture N> 不得超过上面 ${real.length} 张实际挂图，绝不编越界编号；道具/服装没挂图就纯文字写。\n`
        + "② 每个 <Subject N> 定义行引用的 <Picture N> 必须在实际挂图清单里、且那张图的内容与用途匹配这行定义（身份图配角色、地理图配环境、构图图配站位）。没有对应图的场景/站位事实，降级成不带 <Picture N> 的文字锁写进 retention_analysis 与 detailed_description，别留悬空条目。\n"
        + "③ 上面清单里有、正文没定义的图 → 按它的实际内容补一条定义（身份/构图/起始帧按图判断）。\n"
        + "④ <Audio N> 只允许挂在【本集已绑参考音色】表里查得到、且本单元确实定义了该 <Subject N> 的角色上；表里没有的 IMG-ID 不凭空加 Audio。\n"
        + "⑤ 编号连续化：正文用到的 <Picture N>/<Subject N>/<Audio N> 从 1 起连续，不跳号；同一张图在全文只属一个主体。";

      let user = isGen
        ? "这一幕**还没有正文**，请**从零生成**一份完整的 H3 视频提示词：英文正文（六段式：subject_definitions / retention_analysis / detailed_description 等，含逐字台词）+ 逐段中文对照。依据＝下面的实际挂图（每张按 <Picture N> 引用）、已绑音色、以及【创作者的本幕描述】。单元元数据（`- 时长/- 模式` 等）与 `## H3-UNIT` 标题仅供理解，不要输出。\n\n"
          + "只输出两个 ```text 代码块：第一个是英文正文（完整全文），第二个是逐段中文对照；代码块外不要任何解释、不要输出第二个单元。\n\n"
          + (prevTail ? "【已有分镜尾部（前文，仅供接戏，勿重复输出）】本幕第 1 刀须承接这里最后一刀结束时的人物姿态、道具状态、屏幕左右与轴线；人物外观/场景以这些单元的正文为准，不要另起一套。\n```text\n" + prevTail + "\n```\n\n" : "")
          + (block ? "【本单元元数据（仅供理解，勿输出）】\n" + block + "\n\n" : "")
          + (visualAnchor ? "【本单元视觉设定（人物/场景外观的唯一文字依据，逐字采用，不得改写性别/年龄/服装/场景陈设；挂图看得到处以图为准，图上没有的以此为准）】\n```text\n" + visualAnchor + "\n```\n\n" : "")
          + "【本单元实际挂图（<Picture N> 按下面顺序编号，共 " + real.length + " 张）】\n" + realList + "\n\n"
          + writeDiscipline
        : "下面这个 H3-UNIT 的提示词**已有成稿**（框内当前文本），请**在它基础上做最小修改**：只改【创作者的修改要求】要求的地方，未被要求涉及的句子逐字保留（措辞、语序、换行、段落结构都不动），不整体重写、不顺手扩写润色。"
          + "单元元数据（`- 时长/- 模式/- 主体映射` 等行）与 `## H3-UNIT` 标题仅供你理解，不要输出。"
          + "只输出两个 ```text 代码块：第一个是修改后的英文正文（完整全文），第二个是逐段中文对照（同样只在与英文改动处对应修改，其余逐字沿用现稿）；代码块外不要任何解释、不要输出第二个单元。\n\n"
          + "【本单元原始块（正文以下面现稿为准，只看元数据/镜头结构）】\n" + block + "\n\n"
          + "【英文正文现稿（修改底稿）】\n```text\n" + (en.value || "").trim() + "\n```\n\n"
          + "【中文对照现稿（修改底稿）】\n```text\n" + ((zh.value || "").trim() || "（无中文对照现稿：按英文现稿逐段新写一份）") + "\n```\n\n"
          + "【本单元实际挂图（<Picture N> 按下面顺序编号，共 " + real.length + " 张；道具/服装没挂图就纯文字写，绝不编越界编号）】\n" + realList + "\n\n"
          + "【素材对账（硬性，与创作者要求同等优先，不受「最小修改」限制约束）】逐条核正文里每个 <Subject N> / <Picture N> / <Audio N>：\n"
          + "① 正文引用的最大 <Picture N> 不得超过上面 " + real.length + " 张，越界的改号或删除。\n"
          + "② 现稿的 <Subject N> 定义行逐条对账" + (subjectLines.length ? "：\n" + subjectLines.join("\n") : "（现稿没有）") + "\n"
          + "   上面每条都要核：它引用的 <Picture N> 必须在实际挂图清单里、且那张图的内容与用途确实匹配这行定义（身份图配角色、地理图配环境、构图图配站位）。"
          + "标了「越界」或「未引用任何 <Picture N>」而它其实是环境/场景/站位条目的，**整条删掉**，把它承载的几何/材质/光线事实降级成不带 <Picture N> 的文字锁，写进 retention_analysis 与 detailed_description 对应镜头；不许保留悬空条目，也不许只在原句里改个号。\n"
          + "③ 上面清单里有、正文却没定义的图 → 按它的实际内容补一条定义（身份/构图/起始帧按图判断，别照抄旧稿用途）。\n"
          + "④ <Audio N> 只允许挂在【本集已绑参考音色】表里查得到、且本单元确实定义了该 <Subject N> 的角色上：主体条目被删或改号，对应 <Audio N> 行与 retention 里的 Audio 条目一起改/一起删；表里没有的 IMG-ID 不凭空加 Audio。\n"
          + "⑤ 编号连续化：对账后正文用到的 <Picture N>/<Subject N> 从 1 起连续，不跳号；同一张图在全文只属一个主体。\n"
          + "以上 ①~⑤ 只动标签与指代，剧情、镜头数、逐字台词、时长一律不变。";
      if (extraImgs.length) user += "\n\n【补充参考图（仅供你理解画面，排在挂图之后，不占 <Picture N> 编号，正文里不得用 <Picture> 引用它们）】另附 " + extraImgs.length + " 张";
      const vb = await voiceBindingBlock(ep.name, ids).catch(() => "");
      if (vb) user += "\n\n" + vb;
      if (isGen) {
        user += reqText
          ? "\n\n【创作者的本幕描述（据此从零写整幕，逐字台词照抄）】\n" + reqText
          : "\n\n【创作者的本幕描述】本次未填：请完全依据上面实际挂图与已绑音色，自行判断这一幕的画面与镜头写一份完整正文。";
      } else if (reqText) {
        user += "\n\n【创作者的修改要求（优先满足，但只允许改动与此要求直接相关的句子，不得违反上面格式、不得让 <Picture N> 越界、台词非明确要求不擅改）】\n" + reqText;
      } else {
        user += "\n\n【创作者的修改要求】本次未填具体要求：只做上面【素材对账】①~⑤ 的硬性纠偏（越界 <Picture N>、素材被删或换用途后悬空的 <Subject N> 环境条目、附图里明显没有的画面元素），除此之外逐字不动。";
      }

      const ctrl = new AbortController();
      activePromptInferCtrl = ctrl;
      inferBtn.disabled = true; inferBtn.textContent = "推理中…"; stopBtn.hidden = false;
      inferSpin.hidden = false;
      // 文本 API 走 server.py 整包转发（server.py:814 read 完整段），拿不到逐 token 流；
      // 用计时器 + 转圈证明「还活着」，跑完再报总耗时。
      const t0 = Date.now();
      const fmtSec = (s) => (s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${String(s % 60).padStart(2, "0")} 秒`);
      const VERB = isGen ? "生成" : "重写";
      inferNote.textContent = `正在${VERB}本幕提示词…已耗时 0 秒（整段返回后才写回，勿关框）`;
      const tick = setInterval(() => {
        const el2 = Math.round((Date.now() - t0) / 1000);
        inferNote.textContent = `正在${VERB}本幕提示词…已耗时 ${fmtSec(el2)}（整段返回后才写回，勿关框）`;
      }, 1000);
      try {
        const result = await GEN.generate({
          system: tpl.content, user, maxTokens: 16000, signal: ctrl.signal,
          images: [...real.map((s) => s.dataUrl), ...extraImgs.map((im) => im.dataUrl)],
        });
        const fences = [...String(result.content || "").matchAll(/```[a-zA-Z]*\r?\n([\s\S]*?)```/g)].map((m) => m[1].trim()).filter(Boolean);
        const newEn = fences[0] || String(result.content || "").trim();
        const newZh = fences[1] || "";
        if (!newEn) throw new Error("模型没有返回正文");
        unit.prompt = newEn; en.value = newEn;
        if (newZh) { unit.contrast = newZh; zh.value = newZh; }
        await writeBackH3Unit(unit.id, newEn, newZh, boardFile);
        markSynced();
        syncCard();
        const took = fmtSec(Math.round((Date.now() - t0) / 1000));
        inferNote.textContent = result.finishReason === "length"
          ? `已${isGen ? "生成" : "微调"}并写回（耗时 ${took}），但可能被输出上限截断——如不完整再点一次或手工补。`
          : `已完成，耗时 ${took}：已${isGen ? "按图与描述从零生成整幕" : "按诉求微调本单元"}并写回 ${boardFile}。`;
        toast(`已${isGen ? "生成" : "微调"} ${unit.id}（仅本卡，${took}）`);
      } catch (error) {
        if (error?.name === "AbortError") inferNote.textContent = "已停止，未改动。";
        else { inferNote.textContent = "生成失败，正文未改动。"; toast((isGen ? "生成" : "重推理") + "失败：" + (error?.message || error), true); }
      } finally {
        clearInterval(tick); inferSpin.hidden = true;
        inferBtn.disabled = false; syncModeUI(); stopBtn.hidden = true;
        activePromptInferCtrl = null;
      }
    }
    async function manualSave() {
      saveBtn.disabled = true;
      try {
        await writeBackH3Unit(unit.id, en.value.trim(), zh.value.trim(), boardFile);
        markSynced();
        syncCard();
        toast(`已写回 ${unit.id}`);
      } catch (error) { toast("保存失败：" + (error?.message || error), true); }
      finally { saveBtn.disabled = false; }
    }
    inferBtn.addEventListener("click", runInfer);
    stopBtn.addEventListener("click", () => activePromptInferCtrl?.abort());
    saveBtn.addEventListener("click", manualSave);

    overlay._cleanup = () => {
      if (activePromptInferCtrl) { activePromptInferCtrl.abort(); activePromptInferCtrl = null; }
      // 关框时框内文本与最近一次落盘基线不一致 → 补写回一次。旧版要求 savedOnce（本次写过盘才补），
      // 新建空幕→弹窗粘贴正文→直接关框就永远不落盘，卡面停在「缺正文」。
      if (en.value.trim() !== String(syncedEn || "").trim() || zh.value.trim() !== String(syncedZh || "").trim()) {
        writeBackH3Unit(unit.id, en.value.trim(), zh.value.trim(), boardFile)
          .then(() => { markSynced(); syncCard(); toast(`已写回 ${unit.id}`); })
          .catch((error) => { if (error?.message && !/没找到/.test(error.message)) toast("关框同步写回失败：" + error.message, true); });
      }
    };
    const onKey = (e) => { if (e.key === "Escape") closePromptModal(); };
    overlay._onKey = onKey;
    document.addEventListener("keydown", onKey);
    overlay.addEventListener("click", (e) => { if (e.target === overlay) closePromptModal(); });
    close.addEventListener("click", closePromptModal);
    promptModalOverlay = overlay;
    document.body.appendChild(overlay);
  }


  // 保存手动添加的资产：元数据落盘 剧集/<EP>/手动资产.md；带了图片文件才落盘采用。
  async function writeManualAsset(epName, id, name, tag, file) {
    const meta = await readManualAssets(epName);
    // 去重旧条目同 ID。
    for (let i = 0; i < meta.length; i++) {
      if (meta[i].id === id) { meta.splice(i, 1); break; }
    }
    meta.push({ id, name, tag });
    await writeManualAssets(epName, meta);
    if (file) {
      const blob = new Blob([file], { type: file.type || "image/png" });
      await saveAssetBlob({ name: epName }, id, blob, file.type || "image/png");
      toast(`已新增「${id}」资产卡并采用图片`);
    } else {
      toast(`已新增「${id}」资产卡（空卡，可随时上传图片采用）`);
    }
  }

  // 删手动卡记录（连带本地图文件）：写回 手动资产.md。
  async function removeManualAsset(epName, id) {
    const meta = await readManualAssets(epName);
    const rest = meta.filter((m) => m.id !== id);
    if (rest.length === meta.length) return false;
    await writeManualAssets(epName, rest);
    return true;
  }
/* ===== 路由 ===== */
  backBtn.addEventListener("click", (event) => {
    event.preventDefault();
    state.token = "";
    renderDesk();
  });

  // 顶栏文本 API 徽标：嵌入工作台时请外壳切到「设置」并定位文本 API 分区，
  // 独立标签页直接开设置页。外壳/设置补丁未就绪时不报错（用户仍看得见徽标信息）。
  apiChip?.addEventListener("click", () => {
    if (FS.isEmbedded()) {
      try {
        window.parent.postMessage(
          { source: "manshiguang-story-embed", type: "open-settings" },
          window.location.origin,
        );
      } catch (_) { /* iframe 已卸载 */ }
      return;
    }
    window.open("../canvas/settings.html", "_blank", "noopener");
  });

  // 设置页改文本 API 配置/模型时写 localStorage，storage 事件广播到其它 frame：
  // story iframe 只隐藏不销毁，切回来不会重跑 renderDesk，靠这个让徽标实时反映生效配置。
  window.addEventListener("storage", (event) => {
    if (event.key === "manshiguang:canvas-text-api-profiles") refreshApiChip();
  });

  // 工作台 chip 换了资产根目录：重读根状态、重对账、重刷项目列表（frame 只隐藏不销毁，不重跑 boot）。
  window.addEventListener("message", (event) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || data.source !== "manshiguang-studio" || data.type !== "directory-changed") return;
    (async () => {
      try {
        state.hasRoot = await FS.hasRoot();
        state.sub = await FS.effectiveSubdir("story");
        if (state.hasRoot) {
          const { merged } = await FS.reconcileProjects();
          if (merged.length) toast(`已并入根目录：${merged.join("、")}`);
          reportSync(await FS.syncRootProjects(), true);
        }
        await loadProjects();
        if (state.token && !state.projects.some((p) => p.token === state.token)) {
          state.token = ""; state.projectName = ""; state.episodes = [];
        }
        renderDesk();
      } catch (_) { /* 重读失败保持现状，用户可点刷新 */ }
    })();
  });

  async function boot() {
    if (!FS || !RENDER) {
      body.replaceChildren(el("div", "wrap", '<div class="pc-empty"><strong>导演台脚本未加载</strong>请通过本地静态服务器（start.bat）打开本页。</div>'));
      return;
    }
    // 一级根有记录时（含重启后待重新确认），先把旧 webdir 卡对账并入根下同名文件夹，
    // 再扫根补卡。boot 无用户手势，权限=prompt 时扫描报 not-granted——提示点「刷新」即可补。
    // hasRoot 结果缓存进 state：addProject 要同步读它决定走免弹框路径（picker 前不能有 await）。
    try {
      state.hasRoot = await FS.hasRoot();
      if (await hasRootRecord()) {
        state.sub = await FS.effectiveSubdir("story");
        if (state.hasRoot) {
          const { merged } = await FS.reconcileProjects();
          if (merged.length) toast(`已并入根目录：${merged.join("、")}`);
        }
        reportSync(await FS.syncRootProjects(), true); // 静默成功；失败才报人话
      }
    } catch (_) { /* 对账失败不阻断启动，旧卡仍按原 token 可用 */ state.hasRoot = false; }
    await loadProjects();
    // 深链：?project=<token> 命中已注册项目则直接载入
    const wanted = new URLSearchParams(window.location.search).get("project");
    const hit = wanted && state.projects.find((p) => p.token === wanted);
    if (hit) {
      await loadProject(hit.token, hit.name || "", true);
      return;
    }
    renderDesk();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
