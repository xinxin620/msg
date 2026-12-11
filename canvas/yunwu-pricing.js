(() => {
  "use strict";

  // 云雾（OpenLux）图片按次价目 + 分组计价：唯一实现，四页共用（canvas/index、canvas/settings、
  // story/index、motion/index），形态对齐 comfy-pool.js（window.__MS_YUNWU__ + module.exports 冒烟）。
  //
  // 为什么单独成文件：云雾一个模型有多条供应线路（「分组/通道」），价格＝牌价×分组倍率，
  // 同一模型不同分组差近 10 倍。画布用量估算与导演台模型下拉都要按同一分组口径算钱，
  // 抄两份必然漂移（Grsai 表已经吃过「改两处同改」的亏），所以收口到这里。
  //
  // 数据来源（2026-12-11 抓自云雾公开接口，无鉴权）：
  //   牌价/分组归属：https://www.openlux.ai/api/pricing  （quota_type=1 且 model_type=图像）
  //   分组倍率：同站定价页内嵌 group_ratio 字段
  //   校验：倍率×牌价 与用户控制台「分组价格」截图逐条吻合（0.16×0.07353=0.0118 等）
  //
  // 币种：牌价是美元，按用户口径 ×6.7 折成人民币入库，与 Grsai 表同币种（合计仍单币种）。
  // 汇率是**写死常量**，不是实时汇率——云雾改价或汇率波动都要重抄，故花费一律标「估算」。
  //
  // 重要边界：画布/导演台请求云雾时**不带分组参数**（bundle 与补丁都只发 Authorization），
  // 实际走哪个分组由云雾按 API Key 服务端决定。所以本模块的「分组」只是**计价口径**，
  // 不是路由器——切档只改显示单价与估算，不改变真实扣费线路。绝不假装能选路。
  //
  // 「我的分组」（Key 开通的分组）：公开价目表列的是全平台分组，个人 Key 通常只开通其中几个，
  // 没开通的组既进不了下拉，也不参与「智能」档的最低组估算；模型一组不沾＝显裸名不猜价
  // （云雾从不按牌价直扣，没有可用组就没有可算的实付口径）。
  // 口径＝**该 Key 开通的分组是硬上限**：首选云雾计费接口 `GET {base}/v1/dashboard/billing/subscription`
  // （带 Key），返回体 `group` 逗号串就是令牌真实开通组（2026-12-11 实测逐字与控制台一致，精确非推断）；
  // 接口不可用才退回按 `/v1/models` 拉到的模型反推（detectGroups，宽松推断）。三者皆无＝按全部（旧行为）。
  // 手动勾选只能在「开通范围内」进一步收窄（只减不增），永远放不开通范围外的组——
  // 故下拉绝不会出现你没申请的分组。
  // 单价一律四舍五入到**小数点后 3 位**（用户口径）。

  const GROUP_KEY = "manshiguang:canvas-yunwu-group";
  const MINE_KEY = "manshiguang:canvas-yunwu-groups";   // JSON 数组；无键＝看推断，无推断＝全部
  const KEYED_KEY = "manshiguang:canvas-yunwu-key-groups"; // 该 Key 开通的分组（自动）
  const ALL_SENTINEL = "all";      // 旧版「全选」哨兵，现视同「不收窄」（等同无键，用整个开通范围）
  const RATE = 6.7;
  const AUTO = "auto";   // 智能路由：取该模型最低倍率分组（≈实付下限）
  const LIST = "list";   // 已废弃的「牌价档」哨兵：云雾从不按牌价扣费，readGroup 遇旧值回落 auto

  // 分组倍率（公开 group_ratio，仅列图片模型用到的）
  const RATIO = {
    "Aistudio-Gemini-1": 0.17647, "Aistudio-Gemini-2": 0.26471, "Aistudio-Gemini-3": 0.44118, "Aistudio-Gemini-4": 0.95589,
    "Alibaba-1": 0.5, "Alibaba-2": 0.75, "Alibaba-3": 1.1, "Alibaba-image-1": 0.65, "Alibaba-image-2": 0.8,
    "Audio&Video-2": 0.8, "Discounted-Banana-1": 0.07353, "Discounted-Banana-2": 0.10295,
    "Gpt-Image-1": 0.07353, "Gpt-Image-2": 0.09192, "Gpt-Image-3": 0.13787, "MJ-3": 0.147,
    "Pix-CN-1": 0.7, "Pix-GL-1": 0.7, "Special-Muse-1": 0.4412, "Vertex-Gemini-2": 0.3, "Vertex-Gemini-3": 0.9,
    "Vidu-2": 0.8, "Volcengine-1": 0.5, "Volcengine-2": 0.75, "Volcengine-3": 1.1,
    "Volcengine-image-1": 0.74, "Volcengine-image-2": 0.85, "Xai-Grok-1": 0.44118,
  };

  // 图片·按次模型表。usd＝牌价，groups＝该模型可用分组，gres＝云雾描述里**逐组写明**的支持分辨率。
  // gres 只抄描述点名的（云雾原文确实按分组区分分辨率，如「gpt-image-2分组支持1k、2k、4k」），
  // 没点名的模型/分组一律不填＝不显示，绝不按分组名反推。
  // 例外：gpt-image-2.6 两条（sunburst-c/flare-c）描述没写分辨率，但用户确认按同族 2.5 口径维护——
  // 卡片「最大 2160x3840」是 **Gpt-Image-2/3 组**才能到 4K（向下兼容 1K/2K/4K），Gpt-Image-1 组只出 1K（逐组，非一刀切）。
  const IMG = [
    { model: "doubao-seedream-3-0-t2i-250415", usd: 0.015, groups: ["Volcengine-1", "Volcengine-2", "Volcengine-3"] },
    { model: "doubao-seedream-4-0-250828", usd: 0.03, groups: ["Volcengine-1", "Volcengine-2", "Volcengine-3"] },
    { model: "doubao-seedream-4-5-251128", usd: 0.0375, groups: ["Volcengine-1", "Volcengine-2"] },
    { model: "doubao-seedream-5-0-260128", usd: 0.033, groups: ["Volcengine-1", "Volcengine-2"] },
    { model: "doubao-seedream-5-0-pro-260628", usd: 0.001471, groups: ["Volcengine-image-1"] },
    { model: "doubao-seedream-5-5-261028", usd: 0.01, groups: ["Volcengine-image-2"] },
    { model: "gemini-2.5-flash-image", usd: 0.15, groups: ["Aistudio-Gemini-1", "Aistudio-Gemini-2", "Aistudio-Gemini-3", "Aistudio-Gemini-4", "Vertex-Gemini-2", "Vertex-Gemini-3"], gres: { "Aistudio-Gemini-1": "1K" } },   // 卡片「最大 1K」，分组价格表只 AG-1 一行 $0.0265/次无高档（＝0.15×0.17647）；其余组同上限 1K 但表没列＝不编
    { model: "gemini-3-pro-image", usd: 0.33, groups: ["Aistudio-Gemini-1", "Aistudio-Gemini-2", "Aistudio-Gemini-3", "Aistudio-Gemini-4", "Discounted-Banana-1", "Discounted-Banana-2", "Vertex-Gemini-2", "Vertex-Gemini-3"], gres: { "Discounted-Banana-1": "1K/2K/4K", "Discounted-Banana-2": "1K/2K/4K", "Aistudio-Gemini-1": "1K/2K/4K" } },   // 卡片逐组证实（香蕉1 0.0243/0.0243/0.0435、香蕉2 0.034/0.034/0.0609、AG-1 0.0582/0.0582/0.1042＝牌价×倍率×1/1/1.79，1K/2K 同价）；其余组未截图＝不编
    { model: "gemini-3-pro-image-preview", usd: 0.33, groups: ["Aistudio-Gemini-1", "Aistudio-Gemini-2", "Aistudio-Gemini-3", "Aistudio-Gemini-4", "Discounted-Banana-1", "Discounted-Banana-2", "Vertex-Gemini-2", "Vertex-Gemini-3"], gres: { "Discounted-Banana-1": "1K/2K/4K", "Discounted-Banana-2": "1K/2K/4K", "Aistudio-Gemini-1": "1K/2K/4K" } },   // 卡片与 gemini-3-pro-image 逐分同价，同口径
    { model: "gemini-3.1-flash-image", usd: 0.1655, groups: ["Aistudio-Gemini-2", "Aistudio-Gemini-3", "Aistudio-Gemini-4", "Discounted-Banana-1", "Discounted-Banana-2", "Vertex-Gemini-2", "Vertex-Gemini-3"], gres: { "Discounted-Banana-1": "1K/2K/4K", "Discounted-Banana-2": "1K/2K/4K" } },   // 卡片逐组证实（香蕉1 0.0122/0.0183/0.0275、香蕉2 0.017/0.0255/0.0383＝牌价×倍率×1/1.5/2.25）；无 AG-1 组（enable_groups 同）；其余组未截图＝不编
    { model: "gemini-3.1-flash-image-preview", usd: 0.1655, groups: ["Aistudio-Gemini-1", "Aistudio-Gemini-2", "Aistudio-Gemini-3", "Aistudio-Gemini-4", "Discounted-Banana-1", "Discounted-Banana-2", "Vertex-Gemini-2", "Vertex-Gemini-3"], gres: { "Discounted-Banana-1": "1K/2K/4K", "Discounted-Banana-2": "1K/2K/4K", "Aistudio-Gemini-1": "512/1K/2K/4K" } },   // 卡片分组价格表逐组证实（香蕉1 $0.0122/0.0183/0.0275、香蕉2 $0.017/0.0255/0.0383、AG-1 $0.0195(512)/0.0292/0.0438/0.0657＝牌价×倍率×⅔/1/1.5/2.25）；卡片「最大 4K」；其余组未截图＝不编
    { model: "gemini-3.1-flash-lite-image", usd: 0.12923, groups: ["Aistudio-Gemini-3", "Aistudio-Gemini-4", "Vertex-Gemini-2", "Vertex-Gemini-3"] },
    { model: "gemini-nano-banana-2.1", usd: 0.12923, groups: ["Aistudio-Gemini-2", "Aistudio-Gemini-3", "Aistudio-Gemini-4", "Discounted-Banana-1", "Discounted-Banana-2", "Vertex-Gemini-2", "Vertex-Gemini-3"], gres: { "Discounted-Banana-1": "1K/2K/4K", "Discounted-Banana-2": "1K/2K/4K" } },   // 卡片逐组证实香蕉1/2 三档（价 0.0095/0.0142/0.0321、0.0133/0.0199/0.0449 美元＝牌价×倍率×1/1.5/3.4）；其余 5 组未截图＝不编
    { model: "gemini-nano-banana-3", usd: 0.12923, groups: ["Aistudio-Gemini-3", "Aistudio-Gemini-4", "Discounted-Banana-1", "Discounted-Banana-2", "Vertex-Gemini-3"], gres: { "Discounted-Banana-1": "1K/2K/4K/8K", "Discounted-Banana-2": "1K/2K/4K/8K" } },   // 卡片「最大 8K」且描述点名 1K/2K/4K/8K；分组价格表逐组证实（香蕉1 0.0095/0.0142/0.0321/0.0481、香蕉2 0.0133/0.0199/0.0449/0.0673＝牌价×倍率×1/1.5/3.38/5.06）；其余组未截图＝不编
    { model: "gpt-image-2-c", usd: 0.12, groups: ["Gpt-Image-1", "Gpt-Image-2", "Gpt-Image-3"], gres: { "Gpt-Image-1": "1K", "Gpt-Image-2": "1K/2K/4K", "Gpt-Image-3": "1K" } },
    { model: "gpt-image-2.5-flare-c", usd: 0.16, groups: ["Gpt-Image-1", "Gpt-Image-2", "Gpt-Image-3"], gres: { "Gpt-Image-1": "1K", "Gpt-Image-2": "1K/2K/4K", "Gpt-Image-3": "1K/2K/4K" } },
    { model: "gpt-image-2.5-sunburst-c", usd: 0.16, groups: ["Gpt-Image-1", "Gpt-Image-2", "Gpt-Image-3"], gres: { "Gpt-Image-1": "1K", "Gpt-Image-2": "1K/2K/4K", "Gpt-Image-3": "1K/2K/4K" } },
    { model: "gpt-image-2.6-flare-c", usd: 0.16, groups: ["Gpt-Image-1", "Gpt-Image-2", "Gpt-Image-3"], gres: { "Gpt-Image-1": "1K", "Gpt-Image-2": "1K/2K/4K", "Gpt-Image-3": "1K/2K/4K" } },   // 描述未点名，按同族 2.5 逐组口径（用户确认 2026-12-11）
    { model: "gpt-image-2.6-sunburst-c", usd: 0.16, groups: ["Gpt-Image-1", "Gpt-Image-2", "Gpt-Image-3"], gres: { "Gpt-Image-1": "1K", "Gpt-Image-2": "1K/2K/4K", "Gpt-Image-3": "1K/2K/4K" } },   // 描述未点名，按同族 2.5 逐组口径（用户确认 2026-12-11）
    { model: "grok-imagine-image", usd: 0.02, groups: ["Xai-Grok-1"] },
    { model: "mj_blend", usd: 0.3, groups: ["MJ-3"] },
    { model: "mj_high_variation", usd: 0.3, groups: ["MJ-3"] },
    { model: "mj_imagine", usd: 0.3, groups: ["MJ-3"] },
    { model: "mj_low_variation", usd: 0.3, groups: ["MJ-3"] },
    { model: "mj_modal", usd: 0.3, groups: ["MJ-3"] },
    { model: "mj_pan", usd: 0.3, groups: ["MJ-3"] },
    { model: "mj_reroll", usd: 0.3, groups: ["MJ-3"] },
    { model: "mj_upload", usd: 0.003, groups: ["MJ-3"] },
    { model: "mj_upscale", usd: 0.15, groups: ["MJ-3"] },
    { model: "mj_variation", usd: 0.3, groups: ["MJ-3"] },
    { model: "mj_zoom", usd: 0.3, groups: ["MJ-3"] },
    { model: "muse-image", usd: 0.01, groups: ["Special-Muse-1"], gres: { "Special-Muse-1": "1K" } },   // 卡片「最大 1024x1024」＝只 1K，分组价格表无高档（用户截图 2026-12-11）
    { model: "pixverse-image-template", usd: 0.001471, groups: ["Audio&Video-2", "Pix-CN-1", "Pix-GL-1"] },
    { model: "qwen-image-2.0-2026-03-03", usd: 0.029412, groups: ["Alibaba-image-1"] },
    { model: "qwen-image-3.0", usd: 0.001, groups: ["Alibaba-image-2"] },
    { model: "qwen-image-3.0-pro", usd: 0.001, groups: ["Alibaba-image-2"] },
    { model: "qwen-image-max", usd: 0.075, groups: ["Alibaba-image-1"] },
    { model: "qwen-image-max-2025-12-30", usd: 0.075, groups: ["Alibaba-image-1"] },
    { model: "vidu-image-q2", usd: 0.0016, groups: ["Vidu-2"] },
    { model: "z-image-turbo", usd: 0.015, groups: ["Alibaba-1", "Alibaba-2", "Alibaba-3"] },
  ];

  // 画布 bundle 写死的 4 条云雾预设（用户实测≈实付价）。仅在「智能路由」档保留，
  // 且允许前缀命中（云雾按尺寸换名，如 gemini-3.1-flash-image → …-preview-4k）。
  const PRESET = {
    "gemini-3-pro-image-preview": { unit: 0.16, label: "元/张" },
    "gemini-3.1-flash-image": { unit: 0.082, label: "元/张" },
    "gpt-image-2.5-sunburst-c": { unit: 0.15, label: "元/张" },
    "gpt-image-2-c": { unit: 0.11, label: "元/次" },
  };

  const GROUPS = [...new Set(IMG.flatMap((e) => e.groups))].sort();
  const round3 = (n) => Math.round(n * 1e3) / 1e3;
  const find = (model) => IMG.find((e) => e.model === String(model || "").trim()) || null;

  // 「我的分组」＝下拉真正列出的组。口径（20261211-8 重做）：
  //   **Key 开通范围（billing 精确 / detect 兜底）是硬上限**，下拉绝不超过它——
  //   用户没开通的组既进不了下拉，也不参与「智能」档估算（云雾按 Key 服务端路由，没开通就用不上）。
  //   手动勾选（MINE_KEY）只能在「开通范围内」**进一步收窄**，不能放开范围外的组。
  // MINE_KEY 三态：无键/哨兵/全范围数组＝不收窄（用整个开通范围）；空数组＝显式全不勾（云雾价全不估）；
  // 非空子集＝只留这些。旧版把「全选」误存成全量数组、或存了范围外的组，现在都被开通范围自然过滤掉，自愈。
  function ceilingGroups() {
    return readKeyed() || GROUPS.slice();   // 没识别到开通范围才退回全平台（旧行为）
  }
  function readMine() {
    try {
      const raw = JSON.parse(localStorage.getItem(MINE_KEY) || "null");
      if (raw === ALL_SENTINEL) return null;      // 旧「全选」哨兵＝不收窄
      if (!Array.isArray(raw)) return null;       // 无键＝用整个开通范围
      const kept = raw.filter((g) => g in RATIO);
      return kept.length ? kept : [];             // 空数组＝显式全不勾（与 null 区分）
    } catch { return null; }
  }
  function writeMine(list) {
    try {
      if (!Array.isArray(list)) { localStorage.removeItem(MINE_KEY); return; }
      const kept = list.filter((g) => g in RATIO);
      // 勾满开通范围＝不收窄，清键交回 Key 口径（开通范围日后变化时自动跟上，不被旧快照锁死）。
      const ceiling = readKeyed();
      const full = ceiling ? kept.length >= ceiling.length : kept.length >= GROUPS.length;
      if (full) localStorage.removeItem(MINE_KEY);
      else localStorage.setItem(MINE_KEY, JSON.stringify(kept));
    } catch { /* 存不下只影响持久化 */ }
  }

  // 按 Key 反推分组（**兜底口径**，优先用 billingGroups 的精确结果）：云雾 /v1/models
  // **按令牌分组过滤**（不带 Key 才是平台全量），拉到的模型集合就是该 Key 能用的。判据取**可靠的那一面**：
  // 某组支持的模型**一个都没出现**＝该组基本没开通（剔除）；只要出现一个＝可能走这组（保留）。
  // 不能用「全部命中」——云雾很多组共享**完全相同**的模型集（Gpt-Image-1/2/3、各 Gemini、Alibaba-1/2/3…），
  // 接口根本区分不出你具体是哪条，强行二选一反而误删。故同簇组要么全留要么全去，
  // 这是**推断**（偏宽松），billing 接口拿不到时才用它。
  function detectGroups(models) {
    const have = new Set((models || []).map((m) => String(m || "").trim()));
    if (!have.size) return [];
    return GROUPS.filter((g) => IMG.some((e) => e.groups.includes(g) && have.has(e.model)));
  }

  // 云雾计费接口返回的 `group` 逗号串 → 分组数组（只留价目表认识的图片组）。
  // 例："Discounted-Banana-1,Aistudio-Gemini-1,Gpt-Image-1,Anti-Gemini-1" → 前三个（Anti-Gemini 无图片模型）。
  function billingGroups(groupField) {
    return String(groupField || "")
      .split(/[,，;；\s]+/)
      .map((g) => g.trim())
      .filter((g) => g in RATIO);
  }

  // KEYED_KEY 兼容存两种形态：旧＝纯数组（推断），新＝{groups,src}（src="billing" 精确 / "detect" 推断）。
  function readKeyed() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEYED_KEY) || "null");
      const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.groups) ? raw.groups : [];
      const kept = list.filter((g) => g in RATIO);
      return kept.length ? kept : null;   // 空＝没推断出来，不锁死
    } catch { return null; }
  }
  function keyedSource() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEYED_KEY) || "null");
      if (Array.isArray(raw)) return "detect";   // 旧数组＝模型反推
      return raw && Array.isArray(raw.groups) && raw.groups.length ? (raw.src === "billing" ? "billing" : "detect") : "";
    } catch { return ""; }
  }
  function writeKeyed(list, src) {
    try {
      const kept = (Array.isArray(list) ? list : []).filter((g) => g in RATIO);
      if (!kept.length) localStorage.removeItem(KEYED_KEY);
      else localStorage.setItem(KEYED_KEY, JSON.stringify({ groups: kept, src: src === "billing" ? "billing" : "detect" }));
    } catch { /* 存不下只影响持久化 */ }
  }

  // 下拉该列哪些组＝**开通范围 ∩ 手动收窄**。Key 没开通的组永远不进（硬上限），
  // 手动只能在开通范围内进一步挑几个；没识别到开通范围才退回全平台（旧行为）。
  function myGroups() {
    const ceiling = ceilingGroups();
    const mine = readMine();
    return mine === null ? ceiling : ceiling.filter((g) => mine.includes(g));
  }
  // 当前口径的来源，面板如实标注用（别把推断说成事实）：
  // manual＝在开通范围内进一步手动收窄 > billing＝计费接口精确开通 > detect＝模型反推（兜底） > all＝未识别。
  function mineSource() {
    const keyed = keyedSource();
    if (readMine() !== null) return "manual";
    return keyed || "all";
  }
  // 该模型在「我的分组」下真正可用的组（有倍率 且 在当前生效集合里）。
  function usableGroups(entry) {
    const eff = new Set(myGroups());
    return entry.groups.filter((g) => g in RATIO && eff.has(g));
  }

  // 该模型在当前档实际生效的分组名（auto→最低倍率组；指定组不可用→回落最低组）。
  // 无可用组（模型不沾任何已开通组）→ ""，调用方显裸名，绝不回落牌价。
  function effectiveGroup(entry, group) {
    const usable = usableGroups(entry);
    if (!usable.length) return "";
    if (group && group !== AUTO && usable.includes(group)) return group;
    return usable.reduce((a, b) => (RATIO[b] < RATIO[a] ? b : a));
  }

  // 元单价＝牌价(美元)×生效分组倍率×6.7，**保留 3 位小数**（用户口径）。
  // 表里没有、或该模型在已开通分组下无可用组：返回 null（调用方显裸名，不猜）。
  function unit(model, group) {
    const entry = find(model);
    if (!entry) return null;
    const g = effectiveGroup(entry, group);
    return g ? round3(entry.usd * RATIO[g] * RATE) : null;
  }

  // 该模型全部可用分组里出现过的分辨率并集（按 1K<2K<4K<8K 排序）。云雾卡片正文就是这么写的
  // （如「gpt-image-2/3分组支持1k、2k、4k」），代表「这个模型总共能做到几 K」。
  const RES_ORDER = { "512": 0, "1K": 1, "2K": 2, "4K": 3, "8K": 4 };
  function unionRes(entry) {
    if (!entry.gres) return "";
    const seen = [];
    usableGroups(entry).forEach((name) => {
      const r = entry.gres[name];
      if (!r) return;
      r.split("/").forEach((tok) => { if (tok && !seen.includes(tok)) seen.push(tok); });
    });
    return seen.sort((a, b) => (RES_ORDER[a] ?? 99) - (RES_ORDER[b] ?? 99)).join("/");
  }

  // 该分组在**全平台**被多少个图片模型支持（下拉/勾选框标数用：云雾各分组覆盖面差很多，
  // 如 MJ-3 有 11 个模型、Xai-Grok-1 只有 1 个——勾窄组时大片模型会回落，得让人有预期）。
  // 不随「我的分组」过滤：勾选框要如实显每组本身的覆盖，方便决定开不开。
  function groupCount(group) {
    return IMG.reduce((n, e) => n + (e.groups.includes(group) && group in RATIO ? 1 : 0), 0);
  }

  // 该模型是否**点名支持**某分组（价目表收录 且 enable_groups 含它）。未收录＝false（调用方按「不确定」处理）。
  // 与 supports() 区别：supports 问「当前口径下有没有价」，这里问「是不是这个组的成员」，供列表按组折叠。
  function inGroup(model, group) {
    const entry = find(model);
    return Boolean(entry && group && entry.groups.includes(group));
  }

  // 该模型在当前口径下是否有价可算（无可用组＝false；auto 恒有＝最低可用组，但无可用组时为 false）。
  // 不支持所选组时价/组名/分辨率会静默回落可用组——调用方必须显式告诉用户，不能让回落价顶着所选组名。
  function supports(model, group) {
    const entry = find(model);
    if (!entry) return false;
    const usable = usableGroups(entry);
    if (!usable.length) return false;
    const g = group || AUTO;
    return g === AUTO || usable.includes(g);
  }

  // 支持分辨率：
  //   auto（智能路由）→ 该模型跨分组的能力并集（云雾卡片正文写的「最多能做到几 K」）——
  //     系统选组、用户不知道会落到哪组，显「总共支持几 K」最诚实。
  //   显式选某分组 → 按**生效分组**显该组点名的分辨率（Gpt-Image-1 只 1K、Gpt-Image-2 到 4K）；
  //     该模型不支持所选组时随回落组（与行内那个价一一对应）。
  // 描述没点名的模型一律空＝不显示，绝不按分组名反推。
  function res(model, group) {
    const entry = find(model);
    if (!entry || !entry.gres) return "";
    const g = group || AUTO;
    return g === AUTO ? unionRes(entry) : entry.gres[effectiveGroup(entry, g)] || "";
  }

  // 行内标的分组名＝**那个价实际所属的组**：显式选组且模型支持→组名；选了不支持的组→
  // 回落组名（调用方配合 supports() 加「不支持」警示）；auto→「智能」。
  function priceGroup(model, group) {
    const entry = find(model);
    if (!entry) return "";
    const g = group || AUTO;
    return g === AUTO ? "智能" : effectiveGroup(entry, g);
  }

  // 摊成价目表行（host/model/unit/label/source/prefix），供画布 DEFAULT_PRICES 与导演台共用。
  // 无可用分组的模型（一条「我的分组」都不沾）整行不进表：连 bundle 预设价也不给——预设是历史实测，
  // 分组口径以用户勾选为准，调用方显裸名不猜。
  function priceRows(group) {
    const g = group || AUTO;
    const out = [];
    IMG.forEach((e) => {
      const u = unit(e.model, g);
      if (u == null) return;
      const preset = PRESET[e.model];
      if (preset && g === AUTO) {
        out.push({ host: "openlux", model: e.model, unit: preset.unit, label: preset.label, source: "云雾预设", prefix: true });
        return;
      }
      out.push({ host: "openlux", model: e.model, unit: u, label: "元/次", source: "云雾分组价×6.7", prefix: Boolean(preset) });
    });
    return out;
  }

  // 读当前计价分组。牌价档已废（云雾从不按牌价扣费，实付＝牌价×分组倍率），
  // 旧浏览器存的 "list" 一律回落 auto；选的组被移出「我的分组」同样回落 auto（不显用不了的价）。
  function readGroup() {
    let g = "";
    try { g = String(localStorage.getItem(GROUP_KEY) || ""); } catch { return AUTO; }
    if (!g || g === LIST) return AUTO;
    return myGroups().includes(g) ? g : AUTO;
  }
  function writeGroup(value) {
    try { localStorage.setItem(GROUP_KEY, value || AUTO); } catch { /* 存不下只影响持久化 */ }
  }

  const api = {
    GROUP_KEY, MINE_KEY, KEYED_KEY, ALL_SENTINEL, RATE, AUTO, LIST, RATIO, IMG, PRESET, GROUPS,
    unit, res, priceRows, effectiveGroup, priceGroup, supports, groupCount, inGroup,
    readGroup, writeGroup, readMine, writeMine, myGroups, usableGroups, ceilingGroups,
    detectGroups, billingGroups, readKeyed, writeKeyed, mineSource, keyedSource,
  };
  const target = typeof window !== "undefined" ? window : globalThis;
  target.__MS_YUNWU__ = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
