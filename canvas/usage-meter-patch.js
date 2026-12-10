(() => {
  "use strict";

  // 用量统计（usage-meter-patch.js）：包装 window.fetch 于**最内层**（index/settings 里排在
  // 所有 API 补丁**之前**加载，后续补丁的 innerFetch/originalFetch 都链到本包装，
  // 因此看到的是各补丁改写后的最终 URL+body，按真正发送的模型计数）。
  // 只记计费类端点（生图/生视频提交/配音/文本 chat），轮询与任务查询一律不记。
  // 计数存储：localStorage["manshiguang:canvas-usage"]＝{ "YYYY-MM-DD": { "域|host|模型": {ok,fail} } }，留 90 天。
  //
  // 关于价格：上游 /v1/models 接口**不返回价格**，价格只出现在平台控制台网页（Grsai/OpenLux）。
  // 所以这里内置一份「本地价目表」，数据来自用户提供的控制台截图 + bundle 写死的云雾 4 预设，
  // 可在本页编辑。**同一模型在不同平台单价不同**，故按 host 分别匹配；截图里看不到的模型不编价。
  // 价目表会过期，花费一律标「估算」。

  const KEY = "manshiguang:canvas-usage";
  const PRICE_KEY = "manshiguang:canvas-usage-prices";
  const STYLE_ID = "ms-usage-style";
  const TAB_ID = "ms-usage-tab-btn";
  const SECTION_ID = "ms-usage-section";
  const VIEW_CLASS = "ms-usage-view";
  const RETENTION_DAYS = 90;

  // host 关键字 + 模型名「包含」匹配，模型名取最长命中。
  // 来源标注：bundle=画布内置写死；截图=用户提供的控制台页面。
  // 价目表：host 关键字 + 模型名。默认 prefix:false＝**只精确匹配**（目录名一一对应，绝不猜价）；
  // prefix:true 只给「同一模型按尺寸换名」的云雾预设用（如 gemini-3.1-flash-image → …-preview-4k）。
  const DEFAULT_PRICES = [
    // 云雾 openlux：bundle 预设 label 写死（尺寸会换名，故 prefix）
    { host: "openlux", model: "gemini-3-pro-image-preview", unit: 0.16, label: "元/张", source: "云雾预设", prefix: true },
    { host: "openlux", model: "gemini-3.1-flash-image", unit: 0.082, label: "元/张", source: "云雾预设", prefix: true },
    { host: "openlux", model: "gpt-image-2.5-sunburst-c", unit: 0.15, label: "元/张", source: "云雾预设", prefix: true },
    { host: "openlux", model: "gpt-image-2-c", unit: 0.11, label: "元/次", source: "云雾预设", prefix: true },
    // Grsai 控制台「每次调用」（用户截图，2026-12-10 两批共 20 个模型）
    { host: "grsai", model: "gpt-image-2.6", unit: 0.03, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "gpt-image-2.6-sunburst", unit: 0.14, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "gpt-image-2.6-flare", unit: 0.13, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "gpt-image-2.5", unit: 0.03, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "gpt-image-2.5-sunburst", unit: 0.14, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "gpt-image-2.5-flare", unit: 0.13, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "gpt-image-2", unit: 0.03, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "gpt-image-2-vip", unit: 0.13, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "nano-banana-3", unit: 0.07, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "nano-banana-2.1", unit: 0.06, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "nano-banana-pro", unit: 0.09, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "nano-banana-2", unit: 0.06, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "nano-banana-2-lite", unit: 0.022, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "nano-banana-fast", unit: 0.022, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "nano-banana-2-cl", unit: 0.3, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "nano-banana-pro-cl", unit: 0.5, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "nano-banana-2-2k-cl", unit: 0.45, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "nano-banana-2-4k-cl", unit: 0.65, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "nano-banana-pro-4k-vip", unit: 0.9, label: "元/次", source: "Grsai 控制台" },
    { host: "grsai", model: "nano-banana-pro-vip", unit: 0.5, label: "元/次", source: "Grsai 控制台" },
  ];

  // 模型规格快照（Grsai 控制台模型卡片，2026-12-10 截图）：分辨率/能力/积分。
  // 同价格一样，上游 /v1/models 不返回这些，只能本地抄录；**截图里没写的不编**（res/caps 留空即不显示）。
  // 与 DEFAULT_PRICES 同一套匹配口径（host 关键字 + 模型名精确/前缀，见 matchPrice）。
  const DEFAULT_SPECS = [
    { host: "grsai", model: "nano-banana-3", res: "1K/2K/4K", caps: "图层拆分、原生透明", credits: 1400,
      note: "gemini-nano-banana-3，支持分辨率 1K、2K、4K，不支持 8K。支持图层拆分、原生透明；图层拆分与透明度可通过提示词操作。" },
    { host: "grsai", model: "gpt-image-2.6", res: "1K", caps: "GIF、SVG", credits: 600,
      note: "gpt-image-2.6，可生成 GIF、SVG 图，支持 1K。" },
    { host: "grsai", model: "gpt-image-2.6-sunburst", res: "1K/2K/4K", caps: "质量 low/medium/high、GIF", credits: 2800,
      note: "gpt-image-2.6-sunburst，支持 1K、2K、4K，支持质量 low、medium、high，支持 GIF 格式。" },
    { host: "grsai", model: "gpt-image-2.6-flare", res: "1K/2K/4K", caps: "质量 low/medium/high、GIF", credits: 2600,
      note: "gpt-image-2.6-flare，支持 1K、2K、4K，支持质量 low、medium、high，支持 GIF 格式。" },
    { host: "grsai", model: "nano-banana-2.1", res: "1K/2K/4K", caps: "各分辨率同价", credits: 1200,
      note: "gemini-nano-banana-2.1，支持分辨率 1K、2K、4K，所有分辨率价格一致，综合稳定性好。" },
    { host: "grsai", model: "gpt-image-2.5", res: "1K", credits: 600, note: "gpt-image-2.5，支持 1K。" },
    { host: "grsai", model: "gpt-image-2.5-sunburst", res: "1K/2K/4K", caps: "质量 low/medium/high", credits: 2800,
      note: "gpt-image-2.5-sunburst，支持 1K、2K、4K，支持质量 low、medium、high。" },
    { host: "grsai", model: "gpt-image-2.5-flare", res: "1K/2K/4K", caps: "质量 low/medium/high", credits: 2600,
      note: "gpt-image-2.5-flare，支持 1K、2K、4K，支持质量 low、medium、high。" },
    { host: "grsai", model: "gpt-image-2-vip", res: "1K/2K/4K", caps: "能力媲美 nano-banana-2", credits: 2600,
      note: "GPT Image 2 绘画模型，能力媲美 nano banana 2，支持 1K、2K、4K。" },
    // 第二批截图（2026-12-10）：卡片正文没写分辨率的一律留空，不靠模型名反推。
    { host: "grsai", model: "gpt-image-2", res: "1K", credits: 600, note: "gpt-image-2，支持 1K。" },
    { host: "grsai", model: "nano-banana-pro", res: "1K/2K/4K", caps: "各分辨率同价", credits: 1800,
      note: "gemini-3-pro-image-preview，支持分辨率 1K、2K、4K，所有分辨率价格一致，综合稳定性好。" },
    { host: "grsai", model: "nano-banana-2", res: "1K/2K/4K", caps: "各分辨率同价", credits: 1200,
      note: "gemini-3.1-flash-image-preview，支持分辨率 1K、2K、4K，所有分辨率价格一致，综合稳定性好。" },
    // 状态（如「维护中」）不抄录：上游 /v1/models 拿不到，提供商随时会改，本地快照只会误导。
    { host: "grsai", model: "nano-banana-2-lite", credits: 440,
      note: "gemini-3.1-flash-lite-image 模型。" },
    { host: "grsai", model: "nano-banana-fast", caps: "image 格式 + 官方/OpenAI 接口", credits: 440,
      note: "特价版，稳定性好，Google 最新的绘图模型，图片编辑能力强；由 gemini-3.1-flash-lite-image 封装而来，支持 image 格式接口与官方/OpenAI 接口。" },
    { host: "grsai", model: "nano-banana-2-cl", res: "1K", credits: 6000,
      note: "gemini-3.1-flash-image-preview，支持分辨率 1K，稳定。" },
    { host: "grsai", model: "nano-banana-pro-cl", res: "1K", credits: 10000,
      note: "gemini-3-pro-image-preview，支持分辨率 1K，稳定。" },
    { host: "grsai", model: "nano-banana-2-2k-cl", res: "2K", credits: 9000,
      note: "gemini-3.1-flash-image-preview，支持分辨率 2K，稳定。" },
    { host: "grsai", model: "nano-banana-2-4k-cl", res: "4K", credits: 13000,
      note: "gemini-3.1-flash-image-preview，支持分辨率 4K，稳定。" },
    { host: "grsai", model: "nano-banana-pro-4k-vip", res: "4K", caps: "高成本渠道、稳定但贵", credits: 18000,
      note: "gemini-3-pro-image-preview，支持分辨率 4K，高成本渠道，稳定但贵。" },
    { host: "grsai", model: "nano-banana-pro-vip", res: "1K/2K", caps: "高成本渠道、稳定但贵", credits: 10000,
      note: "gemini-3-pro-image-preview，支持分辨率 1K、2K，高成本渠道，稳定但贵。" },
  ];

  // Grsai 目录里 `-c1` 与旧价目表手抄的 `-cl` 是同一模型（数字 1 / 小写 l 视觉混淆），
  // 不归一这些行的单价与规格就永远匹配不上。归一方向唯一，不影响其它命名。
  const specKey = (name) => String(name || "").trim().toLowerCase().replace(/-c1$/, "-cl");

  const escapeHtml = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  const todayKey = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  const dayKeyBefore = (daysAgo) => {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };

  function readJson(key) {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || "null");
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }

  function normalizePrice(value) {
    if (!value || typeof value !== "object") return null;
    const model = String(value.model || "").trim();
    const unit = Number(value.unit);
    if (!model || !Number.isFinite(unit) || unit < 0) return null;
    return {
      host: String(value.host || "").trim(),
      model,
      unit,
      label: String(value.label || "元/次").trim() || "元/次",
      source: String(value.source || "自定义"),
      prefix: Boolean(value.prefix),
    };
  }

  function readPrices() {
    const stored = readJson(PRICE_KEY);
    if (Array.isArray(stored)) {
      const list = stored.map(normalizePrice).filter(Boolean);
      if (list.length) return list;
    }
    return DEFAULT_PRICES.map((entry) => ({ ...entry }));
  }

  function savePrices(list) {
    try {
      localStorage.setItem(PRICE_KEY, JSON.stringify(list));
    } catch { /* 存不下只影响价目表持久化，不影响计数 */ }
  }

  // host 命中 + 模型名匹配。默认**精确相等**（目录名一一对应，避免 nano-banana-2-2k-cl
  // 被 nano-banana-2 抢走）；只有 prefix:true 的条目允许前缀命中（云雾预设按尺寸换名，
  // 如 gemini-3.1-flash-image 命中 gemini-3.1-flash-image-preview-4k），多条命中取最长名。
  function matchPrice(host, model, prices) {
    const h = String(host || "");
    const name = specKey(model);
    let best = null;
    prices.forEach((entry) => {
      if (entry.host && !h.includes(entry.host)) return;
      const hit = name === specKey(entry.model) || (entry.prefix && name.startsWith(specKey(entry.model)));
      if (!hit) return;
      if (!best || entry.model.length > best.model.length) best = entry;
    });
    return best;
  }

  // 规格快照查询：命中返回 {res,caps,credits,note}，没抄过返回 null（调用方不显示，不猜）。
  function modelSpec(urlOrHost, model) {
    return matchPrice(hostFrom(urlOrHost), model, DEFAULT_SPECS);
  }

  function hostFrom(value) {
    const s = String(value || "");
    try {
      return new URL(s).host;
    } catch {
      return s;
    }
  }

  // 各节点下拉在模型名后追加价格用：传完整 URL 或 host 都行，命中返回「（0.12元/次）」，否则空串。
  // 价目表没有的模型返回空串——显示裸名，不猜价。
  function priceLabel(urlOrHost, model) {
    const hit = matchPrice(hostFrom(urlOrHost), model, readPrices());
    return hit ? `（${hit.unit}${hit.label}）` : "";
  }

  // 图片节点下拉用：单价 + 分辨率合成一个后缀「（0.03元/次 · 1K）」。
  // 两项各查各的表（价目表可编辑 / 规格快照抄录），缺一就少一项，全缺返回空串＝裸名，不猜。
  function priceSpecLabel(urlOrHost, model) {
    const price = matchPrice(hostFrom(urlOrHost), model, readPrices());
    const res = modelSpec(urlOrHost, model)?.res;
    const parts = [];
    if (price) parts.push(`${price.unit}${price.label}`);
    if (res) parts.push(res);
    return parts.length ? `（${parts.join(" · ")}）` : "";
  }

  /* ---------- 计数 ---------- */

  function record(domain, host, model, ok) {
    try {
      const usage = readJson(KEY) || {};
      const day = (usage[todayKey()] = usage[todayKey()] || {});
      const key = `${domain}|${host}|${model}`;
      const bucket = (day[key] = day[key] || { ok: 0, fail: 0 });
      if (ok) bucket.ok += 1;
      else bucket.fail += 1;
      const cutoff = dayKeyBefore(RETENTION_DAYS);
      Object.keys(usage).forEach((d) => { if (d < cutoff) delete usage[d]; });
      localStorage.setItem(KEY, JSON.stringify(usage));
      if (active) renderSection();
    } catch { /* 存储不可用就丢这次计数，绝不影响请求本身 */ }
  }

  function hostOf(url) {
    try {
      return new URL(url).host;
    } catch {
      return String(url || "").replace(/^https?:\/\//, "").split("/")[0];
    }
  }

  // 计费请求的模型名：JSON 取 .model、FormData 取 model 字段，取不到记「(未知模型)」仍计次
  function bodyModel(body) {
    if (body && typeof FormData !== "undefined" && body instanceof FormData) {
      return String(body.get("model") || "").trim() || "(未知模型)";
    }
    if (typeof body !== "string" || !body) return "(未知模型)";
    try {
      return String(JSON.parse(body)?.model || "").trim() || "(未知模型)";
    } catch {
      const m = /(?:^|&)model=([^&]*)/.exec(body);
      return m ? decodeURIComponent(m[1]) : "(未知模型)";
    }
  }

  // 返回 {domain, host, model} 或 null（非计费/轮询）
  function classify(url, init) {
    const method = String(init?.method || "GET").toUpperCase();
    if (method !== "POST") return null;
    // 代理转发里藏真地址：/__textapi/proxy?url=…
    let real = String(url || "");
    const prox = /[?&]url=([^&]+)/.exec(real);
    if (prox) { try { real = decodeURIComponent(prox[1]); } catch { /* 原样 */ } }
    const rpath = real.split("?")[0];
    if (!/^https?:\/\//i.test(rpath)) return null;
    const host = hostOf(rpath);
    const body = init?.body;
    const text = typeof body === "string" ? body : "";

    if (/\/v1\/images\/(generations|edits)$/i.test(rpath)) return { domain: "图片", host, model: bodyModel(body) };
    if (/\/v1\/draw\/(nano-banana|completions)$/i.test(rpath)) return { domain: "图片", host, model: bodyModel(body) };
    // Grsai 原生出图端点：model-patch 重建请求走这里（/v1/api/result 是 GET 轮询，天然不计）
    if (/\/v1\/api\/generate$/i.test(rpath)) return { domain: "图片", host, model: bodyModel(body) };
    if (/\/v1beta\/models\/([^/]+):generateContent$/i.test(rpath)) {
      const name = decodeURIComponent(rpath.match(/\/v1beta\/models\/([^/:]+):generateContent$/i)?.[1] || "");
      if (/tts/i.test(name)) return { domain: "语音", host, model: name };
      return { domain: "图片", host, model: name };
    }
    if (/\/v2\/videos\/generations$/i.test(rpath) || /\/v1\/video\/generations$/i.test(rpath) || /\/v1\/videos$/i.test(rpath)) {
      return { domain: "视频", host, model: bodyModel(body) };
    }
    if (/\/t2a_v2$/i.test(rpath) || /\/v1\/audio\/speech$/i.test(rpath)) return { domain: "语音", host, model: bodyModel(body) };
    if (/\/chat\/completions$/i.test(rpath)) {
      const name = bodyModel(body);
      if (/video_length/i.test(text)) return { domain: "视频", host, model: name };
      // 图片/视频链路也走 chat/completions，按名排除，避免把生图计成文本
      if (/image|banana|video|kling|sora|veo|seedance|jimeng|embedding/i.test(name)) return null;
      return { domain: "文本", host, model: name };
    }
    return null; // 轮询 /v1/videos/<task>、拉列表 /v1/models、上传等一律不计
  }

  /* ---------- fetch 包装（最内层） ---------- */

  const innerFetch = window.fetch.bind(window);
  window.fetch = async function usageFetch(input, init) {
    let hit = null;
    try {
      hit = classify(typeof input === "string" ? input : input?.url || "", init);
    } catch { /* 判定失败不影响请求 */ }
    const response = await innerFetch(input, init);
    if (hit) record(hit.domain, hit.host, hit.model, response.ok);
    return response;
  };

  /* ---------- 设置页分区 UI（机制复刻 text-api-patch） ---------- */

  let section = null;
  let tabButton = null;
  let active = false;
  let range = "7"; // today | 7 | 30 | all
  let showPrices = false;

  function installStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .settings-modal__body.${VIEW_CLASS} > *:not(#${SECTION_ID}) { display: none !important; }
      #${SECTION_ID} { display: none; }
      .settings-modal__body.${VIEW_CLASS} > #${SECTION_ID} { display: flex !important; }
      .ms-usage__body { display: flex; flex-direction: column; gap: 14px; }
      .ms-usage__toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .ms-usage__range, .ms-usage__ghost { height: 30px; padding: 0 14px; border: 1px solid #d8c9bb; border-radius: 999px; background: #fff; color: #6d5e52; font: inherit; font-size: 12px; font-weight: 700; cursor: pointer; }
      .ms-usage__range.is-active { border-color: #ff6a1a; background: #fff4ec; color: #d9530d; }
      .ms-usage__ghost:hover, .ms-usage__range:hover { border-color: #ff6a1a; color: #d9530d; }
      .ms-usage__reset { margin-left: auto; height: 30px; padding: 0 14px; border: 1px solid #b4231855; border-radius: 999px; background: #fff; color: #b42318; font: inherit; font-size: 12px; font-weight: 700; cursor: pointer; }
      .ms-usage__table { width: 100%; border-collapse: collapse; font-size: 13px; }
      .ms-usage__table th { padding: 8px 10px; text-align: left; color: #5f5146; font-size: 12px; font-weight: 600; border-bottom: 1px solid #8f7c6829; }
      .ms-usage__table td { padding: 8px 10px; border-bottom: 1px solid #8f7c6814; color: #2f251c; }
      .ms-usage__table td.num { text-align: right; font-variant-numeric: tabular-nums; }
      .ms-usage__table td.model, .ms-usage__table td.host { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; }
      .ms-usage__table td.host { color: #8d7868; }
      .ms-usage__table .fail { color: #b42318; }
      .ms-usage__table .cost { color: #217a50; }
      .ms-usage__domain { padding: 2px 8px; border-radius: 999px; background: #8f7c6814; color: #8d7868; font-size: 11px; }
      .ms-usage__empty { padding: 18px; border-radius: 14px; background: #ffffff8f; color: #8d7868; font-size: 12px; line-height: 1.7; }
      .ms-usage__prices { display: flex; flex-direction: column; gap: 8px; padding: 14px; border: 1px solid #8f7c681f; border-radius: 14px; background: #ffffff8f; }
      .ms-usage__price-row { display: grid; grid-template-columns: 1.1fr 1.6fr 84px 84px 1fr; gap: 8px; align-items: center; }
      .ms-usage__price-row input { height: 30px; box-sizing: border-box; padding: 0 8px; border: 1px solid #8f7c6829; border-radius: 8px; background: #fff; color: #2f251c; font: inherit; font-size: 12px; }
      .ms-usage__price-del { height: 30px; border: 1px solid #b4231855; border-radius: 8px; background: #fff; color: #b42318; font: inherit; font-size: 12px; cursor: pointer; }
      .ms-usage__price-add { align-self: start; height: 30px; padding: 0 14px; border: 1px solid #ff6a1a; border-radius: 999px; background: #fff4ec; color: #d9530d; font: inherit; font-size: 12px; font-weight: 700; cursor: pointer; }
      .ms-usage__footnote { margin: 0; padding: 0 4px; color: #8d7868; font-size: 11px; line-height: 1.7; }
    `;
    document.head.appendChild(style);
  }

  function rangeDays() {
    if (range === "today") return 1;
    if (range === "7") return 7;
    if (range === "30") return 30;
    return Infinity;
  }

  // 按真实日期过滤（不是「最近 N 个有记录的键」）：今天没数据就不该显示昨天的
  function pickedDays() {
    const days = Object.keys(readJson(KEY) || {}).sort().reverse();
    const limit = rangeDays();
    if (!Number.isFinite(limit)) return days;
    const from = dayKeyBefore(limit - 1);
    return days.filter((day) => day >= from);
  }

  function aggregate() {
    const usage = readJson(KEY) || {};
    const map = new Map(); // "域|host|模型" -> row
    pickedDays().forEach((day) => {
      Object.entries(usage[day] || {}).forEach(([key, bucket]) => {
        const parts = key.split("|");
        const domain = parts[0] || "";
        // 兼容旧格式 "域|模型"（无 host 段）
        const host = parts.length >= 3 ? parts[1] : "";
        const model = parts.length >= 3 ? parts.slice(2).join("|") : parts[1] || "(未知模型)";
        const row = map.get(key) || { domain, host, model, ok: 0, fail: 0 };
        row.ok += Number(bucket?.ok) || 0;
        row.fail += Number(bucket?.fail) || 0;
        map.set(key, row);
      });
    });
    return [...map.values()].sort((a, b) => (b.ok + b.fail) - (a.ok + a.fail) || a.model.localeCompare(b.model));
  }

  function money(value) {
    return value >= 0.01 ? value.toFixed(2) : value.toFixed(4);
  }

  function renderPriceEditor(prices) {
    const rows = prices.map((entry, index) => `
      <div class="ms-usage__price-row" data-ms-price-index="${index}">
        <input data-ms-price-field="host" value="${escapeHtml(entry.host)}" placeholder="平台host关键字" />
        <input data-ms-price-field="model" value="${escapeHtml(entry.model)}" placeholder="模型名（包含即命中）" />
        <input data-ms-price-field="unit" value="${escapeHtml(entry.unit)}" placeholder="单价" />
        <input data-ms-price-field="label" value="${escapeHtml(entry.label)}" placeholder="元/次" />
        <button type="button" class="ms-usage__price-del" data-ms-price="del">删除</button>
      </div>`).join("");
    return `
      <div class="ms-usage__prices">
        <div class="ms-usage__price-row"><strong>平台</strong><strong>模型名</strong><strong>单价</strong><strong>单位</strong><span></span></div>
        ${rows}
        <button type="button" class="ms-usage__price-add" data-ms-price="add">＋ 加一条</button>
        <button type="button" class="ms-usage__price-add" data-ms-price="reset">恢复默认价目表</button>
      </div>`;
  }

  function renderSection() {
    installStyles();
    const body = document.querySelector(".settings-modal__body");
    if (!body) return;
    if (!section || !section.isConnected) {
      section = document.getElementById(SECTION_ID) || document.createElement("section");
      section.id = SECTION_ID;
    }
    section.className = "settings-section";
    const prices = readPrices();
    const rows = aggregate();
    let totalCost = 0;
    let pricedCount = 0;
    const trs = rows.map((row) => {
      const hit = matchPrice(row.host, row.model, prices);
      const cost = hit ? hit.unit * row.ok : null;
      if (cost != null) { totalCost += cost; pricedCount += 1; }
      return `
        <tr>
          <td><span class="ms-usage__domain">${escapeHtml(row.domain)}</span></td>
          <td class="model" title="${escapeHtml(row.model)}${hit ? `\n按「${hit.model}」${hit.unit}${hit.label}（${hit.source}）` : "\n价目表里没有这个模型"}">${escapeHtml(row.model)}</td>
          <td class="host">${escapeHtml(row.host)}</td>
          <td class="num">${row.ok}</td>
          <td class="num${row.fail ? " fail" : ""}">${row.fail}</td>
          <td class="num cost">${cost == null ? "—" : `≈${money(cost)} ${hit.label}`}</td>
        </tr>`;
    }).join("");
    const ranges = [["today", "今天"], ["7", "近 7 天"], ["30", "近 30 天"], ["all", `全部（${RETENTION_DAYS} 天）`]];
    section.innerHTML = `
      <div class="settings-section__header">
        <h3>用量统计</h3>
        <p>按**真正发送出去的请求**统计各模型调用次数（成功/失败分列）。只统计计费类请求，轮询与拉列表不计数。</p>
      </div>
      <div class="ms-usage__body">
        <div class="ms-usage__toolbar">
          ${ranges.map(([id, label]) => `<button type="button" class="ms-usage__range${range === id ? " is-active" : ""}" data-ms-usage-range="${id}">${label}</button>`).join("")}
          <button type="button" class="ms-usage__ghost" data-ms-usage="prices">价目表（${prices.length}）</button>
          <button type="button" class="ms-usage__reset" data-ms-usage="reset">清空计数</button>
        </div>
        ${showPrices ? renderPriceEditor(prices) : ""}
        ${rows.length
          ? `<table class="ms-usage__table">
              <thead><tr><th>域</th><th>模型</th><th>平台</th><th style="text-align:right">成功</th><th style="text-align:right">失败</th><th style="text-align:right">估算花费</th></tr></thead>
              <tbody>${trs}</tbody>
            </table>
            <p class="ms-usage__footnote">合计估算 <strong class="cost">≈${money(totalCost)} 元</strong>（${pricedCount}/${rows.length} 行命中价目表）。上游接口不返回价格，价目表是本地维护的控制台单价快照，会过期；未命中的行花费显示「—」，不猜价。</p>`
          : `<div class="ms-usage__empty">该时间段还没有计数。用画布生成一次（文本/图片/视频/语音）后回来刷新。</div>`}
        <p class="ms-usage__footnote">计数存在本浏览器 localStorage["${KEY}"]，按天保留 ${RETENTION_DAYS} 天，换浏览器/清缓存即丢。花费只按成功次数乘单价，失败请求平台一般不扣费、不计入花费。</p>
      </div>
    `;
    if (section.parentElement !== body || body.lastElementChild !== section) body.appendChild(section);
  }

  function mountTabButton() {
    const nav = document.querySelector(".settings-sidebar__nav");
    if (!nav) return false;
    if (tabButton && tabButton.isConnected) return true;
    const existing = document.getElementById(TAB_ID);
    if (existing && existing.parentElement === nav) {
      tabButton = existing;
      return true;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.id = TAB_ID;
    button.className = "settings-sidebar__item";
    button.innerHTML = '<span aria-hidden="true">📊</span><span>用量统计</span>';
    const comfy = [...nav.querySelectorAll(".settings-sidebar__item")].find((item) =>
      /ComfyUI设置/.test(item.textContent || ""),
    );
    if (comfy?.nextSibling) nav.insertBefore(button, comfy.nextSibling);
    else nav.appendChild(button);
    tabButton = button;
    return true;
  }

  function activate() {
    const body = document.querySelector(".settings-modal__body");
    if (!body) return false;
    if (!mountTabButton()) return false;
    active = true;
    document.querySelectorAll(".settings-sidebar__nav .settings-sidebar__item").forEach((item) => item.classList.remove("is-active"));
    tabButton.classList.add("is-active");
    renderSection();
    body.classList.add(VIEW_CLASS);
    body.scrollTop = 0;
    return true;
  }

  function deactivate() {
    active = false;
    document.querySelector(".settings-modal__body")?.classList.remove(VIEW_CLASS);
    tabButton?.classList.remove("is-active");
    section?.remove();
  }

  // 价目表编辑：input 委托写回，避免每敲一个字重渲染整块丢焦点
  function handlePriceInput(event) {
    const field = event.target?.closest?.("[data-ms-price-field]");
    if (!field || !section?.contains(field)) return;
    const rowEl = field.closest("[data-ms-price-index]");
    if (!rowEl) return;
    const prices = readPrices();
    const index = Number(rowEl.dataset.msPriceIndex);
    const entry = prices[index];
    if (!entry) return;
    const key = field.dataset.msPriceField;
    entry[key] = key === "unit" ? Number(field.value) : field.value;
    savePrices(prices);
  }

  document.addEventListener("input", handlePriceInput);

  document.addEventListener("click", (event) => {
    const navItem = event.target?.closest?.(".settings-sidebar__item");
    if (navItem) {
      if (navItem.id === TAB_ID) {
        event.preventDefault();
        event.stopPropagation();
        activate();
      } else if (active) {
        deactivate();
      }
      return;
    }
    if (!section || !section.contains(event.target)) return;
    const rangeBtn = event.target?.closest?.("[data-ms-usage-range]");
    if (rangeBtn) {
      range = rangeBtn.dataset.msUsageRange;
      renderSection();
      return;
    }
    if (event.target?.closest?.('[data-ms-usage="prices"]')) {
      showPrices = !showPrices;
      renderSection();
      return;
    }
    const priceAction = event.target?.closest?.("[data-ms-price]");
    if (priceAction) {
      const prices = readPrices();
      if (priceAction.dataset.msPrice === "add") {
        prices.push({ host: "", model: "", unit: 0, label: "元/次", source: "自定义" });
        savePrices(prices);
      } else if (priceAction.dataset.msPrice === "reset") {
        try { localStorage.removeItem(PRICE_KEY); } catch { /* ignore */ }
      } else if (priceAction.dataset.msPrice === "del") {
        const index = Number(priceAction.closest("[data-ms-price-index]")?.dataset.msPriceIndex);
        if (Number.isFinite(index)) prices.splice(index, 1);
        savePrices(prices);
      }
      renderSection();
      return;
    }
    if (event.target?.closest?.('[data-ms-usage="reset"]')) {
      if (window.confirm("确认清空全部用量计数？不影响 API 配置与价目表。")) {
        try { localStorage.removeItem(KEY); } catch { /* ignore */ }
        renderSection();
      }
    }
  }, true);

  // 侧栏 tab 要主动挂载（同各 API 补丁的 sync 机制）：设置弹窗/整页打开时注入，
  // 只靠 activate() 里 mount 是鸡生蛋——tab 不存在就没人点得到它。
  function sync() {
    if (!document.querySelector(".settings-sidebar__nav")) return;
    mountTabButton();
  }
  new MutationObserver(sync).observe(document.documentElement, { childList: true, subtree: true });
  sync();

  window.__MS_USAGE__ = {
    version: "20261210-11",
    read: () => readJson(KEY) || {},
    aggregate,
    prices: readPrices,
    matchPrice,
    priceLabel,
    priceSpecLabel,
    modelSpec,
  };
})();
