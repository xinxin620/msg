(() => {
  "use strict";

  // 出片层（03「出片」）：只读复用画布的视频 API 配置 + ComfyUI 配置，把一个 H3-UNIT
  // （英文六段提示词 + 按 <Picture N> 顺序的参考图 dataURL）提交成一次视频任务，轮询取回。
  // 与 story-img.js 同构：传输/comfy 管道各自带一份（那些函数都是 IIFE 私有、没导出），
  // 保持两文件独立；结果下载复用 IMG.resultToBlob（{blob}/{dataUrl}/{url} 三态已覆盖视频）。
  // 不依赖画布页：video-api-patch 的 fetch 拦截器不在 story 页加载，故直接读 localStorage。
  // 直连被 CORS 拦时回退 server.py 的 /__textapi/proxy，与 story-img 同一通道。
  // 任何缺配置/失败都 throw new Error(中文)，绝不静默返回空结果。

  const VIDEO_PROFILES_KEY = "manshiguang:canvas-video-api-profiles"; // 同 canvas/video-api-patch.js
  const BUILTIN_ID = "yunwu";
  const DEFAULT_BASE_URL = "https://api.openlux.ai/v1";
  const PROXY_PREFIX = "/__textapi/";
  const VIDEO_SUBMIT_PATH = "/v2/videos/generations";
  const VIDEO_POLL_INTERVAL_MS = 4000;
  const VIDEO_POLL_MAX_TRIES = 150; // ≈10 分钟上限（视频比图慢得多）

  const COMFY_KEY = "manshiguang:canvas-comfyui";
  const COMFY_PROXY = "/__comfy/";
  const COMFY_POLL_MS = 2000;
  const COMFY_TIMEOUT_MS = 15 * 60 * 1000;
  const COMFY_HELPER = () => window.__MS_COMFY_WORKFLOW__;
  const IMG = () => window.__MS_STORY_IMG__;

  // 视频末端节点（comfyVideoWorkflows 判「出视频」用）：VHS 合成器 / 各类 SaveVideo。
  const VIDEO_SINK_RE = /^(VHS_VideoCombine|SaveVideo|CreateVideo|VideoCombine|EasyVideoSave|SaveAnimatedWEBP|SaveAnimatedPNG|SaveVideoWebM)$/i;
  const VIDEO_SINK_NAME_RE = /video|webm|mp4/i;
  // 视频模型判定（抄 canvas VIDEO_MODEL_RE + NON_VIDEO 兜底，候选下拉只列视频模型）。
  const VIDEO_MODEL_RE = /video|veo|kling|sora|hailuo|minimax|seedance|jimeng|wan\d|wan-|runway|pika|vidu|luma|i2v|t2v|grokvideo|animated|motion/i;
  const NON_VIDEO_MODEL_RE = /embedding|rerank|moderation|whisper|tts|audio|speech|transcri|ocr|chat|text|embed|image|banana|imagen|flux|dall|stable-diffusion|sdxl|seedream|seededit|kolors|midjourney|^mj[-_.]|draw|paint|gpt-4|gpt-3/i;

  function readJson(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function normalizeBaseUrl(raw) {
    const text = String(raw || "").trim();
    if (!text) return "";
    try {
      const url = new URL(text);
      const path = url.pathname
        .replace(/\/v2\/videos\/generations(?:\/.*)?$/i, "")
        .replace(/\/v1\/video\/generations(?:\/.*)?$/i, "")
        .replace(/\/v1\/videos(?:\/.*)?$/i, "")
        .replace(/\/v1\/chat\/completions$/i, "")
        .replace(/\/v1\/models(\/.*)?$/i, "")
        .replace(/\/v1beta(\/.*)?$/i, "")
        .replace(/\/v1$/i, "")
        .replace(/\/models$/i, "")
        .replace(/\/+$/, "");
      return `${url.origin}${path}`;
    } catch (_) {
      return text.replace(/\/+$/, "");
    }
  }

  function isVideoModel(model) {
    const id = String(model || "");
    if (!id || NON_VIDEO_MODEL_RE.test(id)) return false;
    return VIDEO_MODEL_RE.test(id);
  }

  /* ===== 传输层：直连被 CORS 拦时回退 /__textapi/proxy（与 story-img 同实现） ===== */
  async function requestUpstream(url, init) {
    let directError = null;
    try {
      return await fetch(url, init);
    } catch (error) {
      directError = error;
    }
    const proxied = `${PROXY_PREFIX}proxy?url=${encodeURIComponent(url)}`;
    let response;
    try {
      response = await fetch(proxied, { ...init, mode: "same-origin" });
    } catch (proxyError) {
      throw new Error(`出片请求失败：${directError?.message || directError}；本机转发同样失败（${proxyError?.message || proxyError}），请确认 start.bat 已启动。`);
    }
    if (response.status === 404) {
      const text = await response.clone().text().catch(() => "");
      if (text.includes("接口不存在")) {
        throw new Error("本机 server.py 还是旧版本，未包含文本 API 转发接口，请重启 start.bat 后再试。");
      }
    }
    return response;
  }

  function withTimeout(fn, ms, signal) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    if (signal) signal.addEventListener("abort", () => controller.abort(), { once: true });
    return fn(controller.signal).finally(() => clearTimeout(timer));
  }

  function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      if (signal) signal.addEventListener("abort", () => { clearTimeout(t); reject(new Error("已停止出片。")); }, { once: true });
    });
  }

  async function readResponsePayload(response) {
    const text = await response.text();
    if (!text.trim()) return { payload: null, text: "" };
    try {
      return { payload: JSON.parse(text), text };
    } catch (_) {
      return { payload: null, text };
    }
  }

  function upstreamMessage(payload, text) {
    const error = payload?.error;
    const value =
      (error && typeof error === "object" ? error.message || error.type || JSON.stringify(error) : error) ||
      payload?.errorMessage || payload?.fail_reason || payload?.msg || payload?.message ||
      text || "上游未返回错误正文";
    const message = String(value).replace(/\s+/g, " ").trim();
    return message.length > 600 ? `${message.slice(0, 600)}…` : message;
  }

  function upstreamError(label, response, payload, text) {
    return new Error(`${label} HTTP ${response.status}: ${upstreamMessage(payload, text)}`);
  }

  function taskIdOf(payload) {
    const data = payload?.data ?? payload;
    const pick = (v) => (typeof v === "string" && v.trim() ? v.trim() : "");
    return pick(data?.task_id) || pick(data?.id) || pick(payload?.task_id) || pick(payload?.id)
      || pick(data?.data?.id) || pick(payload?.data?.task_id) || "";
  }

  // 视频结果地址抽取（图片 extractUrls 的视频字段超集）：data[].url|video_url|file_url、
  // data.url|output|result|download_url、顶层 url|video_url|result_url|download_url、data.urls[]、videos[]。
  function extractVideoUrls(payload) {
    const urls = [];
    const push = (value) => {
      if (typeof value === "string" && value.trim() && !/^data:image\//i.test(value)) urls.push(value.trim());
      else if (value && typeof value === "object") {
        const url = value.video_url || value.url || value.file_url || value.download_url || value.result_url;
        if (typeof url === "string" && url.trim()) urls.push(url.trim());
      }
    };
    const data = payload?.data ?? payload;
    if (Array.isArray(data)) data.forEach(push);
    else if (data && typeof data === "object") {
      push(data);
      ["url", "video_url", "file_url", "download_url", "result_url", "output"].forEach((k) => push(data?.[k]));
      if (Array.isArray(data.urls)) data.urls.forEach(push);
      if (Array.isArray(data.videos)) data.videos.forEach(push);
      if (Array.isArray(data.results)) data.results.forEach(push);
    }
    if (data && typeof data === "object" && Array.isArray(data.output)) data.output.forEach(push);
    return [...new Set(urls)];
  }

  /* ===== 视频 API 配置：只读画布已建中转（profile），不写回 ===== */
  function videoProfiles() {
    const stored = readJson(VIDEO_PROFILES_KEY, null);
    const list = Array.isArray(stored?.profiles) ? stored.profiles : [];
    const profiles = list.filter(Boolean);
    if (!profiles.some((p) => p.id === BUILTIN_ID)) {
      profiles.unshift({ id: BUILTIN_ID, name: "云雾", builtin: true, apiKey: "", baseUrl: "", videoModel: "", modelCatalog: [], selectedModels: [] });
    }
    return { activeId: stored?.activeId || "", profiles };
  }

  function activeVideoProfile() {
    const { activeId, profiles } = videoProfiles();
    return profiles.find((p) => p.id === activeId) || profiles.find((p) => p.builtin) || profiles[0] || null;
  }

  function selectedVideoModels(profile) {
    const catalog = (Array.isArray(profile?.modelCatalog) ? profile.modelCatalog : []).filter(isVideoModel);
    const allowed = new Set(catalog);
    const selected = (Array.isArray(profile?.selectedModels) ? profile.selectedModels : [])
      .map((m) => String(m || "").trim()).filter((m) => m && allowed.has(m));
    return selected.length ? selected : catalog;
  }

  function videoTransit(profile) {
    const base = normalizeBaseUrl(profile.baseUrl) || (profile.builtin ? normalizeBaseUrl(DEFAULT_BASE_URL) : "");
    const host = (() => { try { return new URL(base).host; } catch (_) { return base; } })();
    return {
      id: profile.id,
      name: profile.name || profile.id,
      builtin: !!profile.builtin,
      base,
      host: host || "未填地址",
      label: (profile.builtin ? "云雾（内置）" : (profile.name || profile.id)) + (host ? ` · ${host}` : ""),
      models: selectedVideoModels(profile),
    };
  }

  // 指定中转 + 指定/自动模型的完整出片配置。返回 { profileId, profileName, base, key, model, ready, missing[] }；缺项不 throw。
  function resolveVideoConfig(profileId, modelOverride) {
    const { profiles } = videoProfiles();
    let profile = profiles.find((p) => p.id === profileId) || null;
    if (!profile) profile = activeVideoProfile();
    if (!profile) {
      return { profileId: "", profileName: "", base: "", key: "", model: "", ready: false, missing: ["还没有视频 API 中转，请先到「设置 · 视频API来源设置」添加并启用一个视频模型"] };
    }
    const base = normalizeBaseUrl(profile.baseUrl) || (profile.builtin ? normalizeBaseUrl(DEFAULT_BASE_URL) : "");
    const key = String(profile.apiKey || "").trim();
    const models = selectedVideoModels(profile);
    let model = String(modelOverride || "").trim();
    if (!model) model = profile.videoModel || models[0] || "";
    const missing = [];
    if (!base) missing.push("接口地址（Base URL）");
    if (!key) missing.push("API 密钥");
    if (!model) missing.push("视频模型名");
    return { profileId: profile.id, profileName: profile.name || profile.id, base, key, model, ready: missing.length === 0, missing };
  }

  function videoTransits() {
    const { activeId, profiles } = videoProfiles();
    return profiles.map((p) => {
      const t = videoTransit(p);
      t.active = p.id === activeId || (!activeId && !!p.builtin);
      return t;
    });
  }

  function transitDefaultModel(profileId) {
    const { profiles } = videoProfiles();
    const profile = profiles.find((p) => p.id === profileId) || activeVideoProfile();
    if (!profile) return "";
    return profile.videoModel || selectedVideoModels(profile)[0] || "";
  }

  function videoReady() {
    return resolveVideoConfig("", "").ready;
  }

  /* ===== 视频 API：提交 → 轮询 → { url } ===== */
  function buildVideoBody({ model, prompt, images, duration, aspectRatio, resolution }) {
    const body = {
      model,
      prompt: String(prompt || "").trim() || " ",
      aspect_ratio: aspectRatio || "16:9",
      ratio: aspectRatio || "16:9",
      watermark: false,
    };
    if (Number.isFinite(duration) && duration > 0) body.duration = Math.round(duration);
    if (resolution) body.resolution = resolution;
    const refs = Array.isArray(images) ? images.filter((x) => typeof x === "string" && x) : [];
    if (refs.length) {
      body.images = refs.slice(0, 3);
      body.image = { url: refs[0] };
    }
    return body;
  }

  async function submitVideo(cfg, body, signal) {
    const response = await withTimeout(
      (sig) => requestUpstream(`${cfg.base}${VIDEO_SUBMIT_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${cfg.key}` },
        body: JSON.stringify(body),
        signal: sig,
      }),
      60 * 1000,
      signal,
    );
    const { payload, text } = await readResponsePayload(response);
    if (!response.ok) throw upstreamError("视频提交", response, payload, text);
    if (payload?.error) throw new Error(`视频提交：${upstreamMessage(payload, text)}`);
    if (typeof payload?.code === "number" && payload.code !== 0) {
      throw new Error(`视频提交 code ${payload.code}：${upstreamMessage(payload, text)}`);
    }
    return { payload, text };
  }

  async function generateVideo({ prompt, images = [], duration, aspectRatio, resolution, model, profileId, signal } = {}) {
    const active = activeVideoProfile();
    const cfg = resolveVideoConfig(profileId || (active ? active.id : ""), model || "");
    if (!cfg.ready || !cfg.model) {
      throw new Error(`视频 API 未就绪（缺少：${cfg.missing.join("、")}）。请先到「设置 · 视频API来源设置」补全配置。`);
    }
    let body = buildVideoBody({ model: cfg.model, prompt, images, duration, aspectRatio, resolution });
    let submit = await submitVideo(cfg, body, signal);
    // 网关若嫌 duration 要 seconds（openlux 视频格式），换字段重试一次。
    if (/(seconds|duration)/i.test(upstreamMessage(submit.payload, submit.text)) && body.duration != null) {
      body = { ...body, seconds: body.duration };
      delete body.duration;
      submit = await submitVideo(cfg, body, signal);
    }
    const immediate = extractVideoUrls(submit.payload);
    if (immediate.length) return { url: immediate[0] };
    const taskId = taskIdOf(submit.payload);
    if (!taskId) throw new Error(`视频接口没返回任务编号，拿不到结果：${upstreamMessage(submit.payload, submit.text)}`);

    for (let tries = 0; tries < VIDEO_POLL_MAX_TRIES; tries++) {
      if (signal?.aborted) throw new Error("已停止出片。");
      await sleep(VIDEO_POLL_INTERVAL_MS, signal);
      const response = await requestUpstream(
        `${cfg.base}${VIDEO_SUBMIT_PATH}/${encodeURIComponent(taskId)}`,
        { method: "GET", headers: { Accept: "application/json", Authorization: `Bearer ${cfg.key}` }, signal },
      );
      const { payload, text } = await readResponsePayload(response);
      if (!response.ok) throw upstreamError("视频查询", response, payload, text);
      if (payload?.error) throw new Error(`视频查询：${upstreamMessage(payload, text)}`);
      const urls = extractVideoUrls(payload);
      if (urls.length) return { url: urls[0] };
      const status = String(payload?.status || payload?.data?.status || payload?.state || "").toLowerCase();
      if (/fail|error|cancel|timeout|violation/.test(status)) throw new Error(`视频生成失败：${upstreamMessage(payload, text)}`);
    }
    throw new Error(`视频生成超时（任务 ${taskId}）。可稍后到画布或重提。`);
  }

  /* ===== ComfyUI 后端：复用 story-img 的 comfyConfig/comfyReady（已导出），自带视频版管道 ===== */
  function normalizeComfyUrl(raw) {
    const text = String(raw || "").trim();
    if (!text) return "";
    const withScheme = /^https?:\/\//i.test(text) ? text : `http://${text}`;
    try {
      const url = new URL(withScheme);
      return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
    } catch (_) {
      return withScheme.replace(/\/+$/, "");
    }
  }

  function comfyConfig() {
    const cs = readJson(COMFY_KEY, null);
    const profiles = cs && Array.isArray(cs.profiles) ? cs.profiles : [
      { id: "local", name: "本地 ComfyUI", baseUrl: "http://127.0.0.1:8188", apiKey: "" },
    ];
    const activeId = cs?.activeId || "local";
    const profile = profiles.find((p) => p && p.id === activeId) || profiles[0] || null;
    if (!profile || !profile.baseUrl || !normalizeComfyUrl(profile.baseUrl)) {
      return { ready: false, missing: ["ComfyUI 服务地址", "请先到「设置 · ComfyUI 设置」填好并启用一个 ComfyUI"] };
    }
    const url = normalizeComfyUrl(profile.baseUrl);
    const list = Array.isArray(profile.selectedWorkflows) ? profile.selectedWorkflows : [];
    // 不按条目 baseUrl 过滤（同 story-img）：改地址清勾的坑，勾选由 profile 本身隔离
    const paths = list
      .map((item) => (typeof item === "string" ? item : item && item.path))
      .filter(Boolean);
    const missing = [];
    if (!paths.length) missing.push("没有已勾选的 ComfyUI 工作流，请到画布 ComfyUI 节点或「ComfyUI 设置」勾选");
    return { ready: missing.length === 0, profile, base: url, key: profile.apiKey || "", workflows: paths, missing };
  }

  function comfyReady() {
    return comfyConfig().ready;
  }

  function comfyHeaders(profile) {
    const headers = {};
    if (profile && profile.apiKey && profile.apiKey.trim()) headers["X-MS-Comfy-Key"] = profile.apiKey.trim();
    return headers;
  }

  function comfyCheckedWorkflows(profile) {
    const list = Array.isArray(profile?.selectedWorkflows) ? profile.selectedWorkflows : [];
    return list
      .map((item) => {
        const path = (typeof item === "string" ? item : item && item.path) || "";
        if (!path) return null;
        const name = (item && typeof item === "object" && item.name) ? item.name : path.split("/").filter(Boolean).pop() || path;
        return { path, name };
      })
      .filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  }

  async function comfyReadWorkflow(base, apiKey, path) {
    const response = await fetch(
      `${COMFY_PROXY}api/userdata/${encodeURIComponent(`workflows/${path}`)}?base=${encodeURIComponent(base)}`,
      { method: "GET", cache: "no-store", headers: comfyHeaders({ apiKey }) },
    );
    const text = await response.text();
    let payload = null;
    try { payload = JSON.parse(text); } catch (_) { payload = null; }
    if (!response.ok) throw new Error(`读取工作流失败 HTTP ${response.status}`);
    const helper = COMFY_HELPER();
    if (!payload || (!Array.isArray(payload.nodes) && !helper.isApiFormat(payload))) {
      throw new Error("这个文件不是可执行的 ComfyUI 工作流（既无 nodes 数组，也不是 API 格式）。");
    }
    return helper.convert(payload, {});
  }

  // 「勾选的」ComfyUI 工作流里，哪些是**出视频**的（comfyImageWorkflows 的反向）：
  // 末端/保存节点命中 VHS_VideoCombine/SaveVideo 等才算；读不到/判不准的剔掉（保守）。
  async function comfyVideoWorkflows(profile) {
    const helper = COMFY_HELPER();
    if (!helper) return [];
    const base = normalizeComfyUrl(profile.baseUrl);
    const checked = comfyCheckedWorkflows(profile);
    const out = [];
    for (const wf of checked) {
      try {
        const prompt = await comfyReadWorkflow(base, profile.apiKey, wf.path);
        const classTypes = Object.values(prompt || {}).map((n) => String(n?.class_type || ""));
        const isVideo = classTypes.some((c) => VIDEO_SINK_RE.test(c)) || classTypes.some((c) => VIDEO_SINK_NAME_RE.test(c) && /save|combine|export/i.test(c));
        if (isVideo) out.push(wf);
      } catch (_) { /* 读不到/转换失败：判不出是否出视频，剔掉 */ }
    }
    return out;
  }

  // 提示词注入（抄 story-img injectPrompt 的启发式，无 object_info 时按自由文本字段放行）。
  function injectPrompt(prompt, promptText) {
    const helper = COMFY_HELPER();
    const editable = helper.editableFields(prompt);
    const POSITIVE_RE = /(^|[^a-z])(text|prompt|positive)|prompt$/i;
    const NEGATIVE_RE = /negative|nagative|bad|unwant/i;
    const SYSTEM_SLOT_RE = /(^|_)(system|role|instruction|persona)(_|$)/i;
    const TEXT_INPUT_CLASS_RE = /^(PrimitiveStringMultiline|PrimitiveString|StringLiteralEvalPrimitive|Comfy__StringPrimitive|TextMultiline|StringFunction)$/i;
    const feedsTo = {};
    for (const node of Object.values(prompt || {})) {
      for (const [key, value] of Object.entries(node?.inputs || {})) {
        if (Array.isArray(value)) (feedsTo[String(value[0])] = feedsTo[String(value[0])] || []).push(key);
      }
    }
    const isSystemKey = (k) => SYSTEM_SLOT_RE.test(String(k || ""));
    const edits = {};
    let writable = 0;
    for (const field of editable) {
      if (typeof field.value !== "string") continue;
      if (NEGATIVE_RE.test(field.key) || /expression/i.test(field.key)) continue;
      if (isSystemKey(field.key) || (feedsTo[field.nodeId] || []).some(isSystemKey)) continue;
      const isTextNode = TEXT_INPUT_CLASS_RE.test(field.classType);
      if (!isTextNode && !POSITIVE_RE.test(field.key)) continue;
      if (/^(image|audio|video|mask|seed|steps|width|height)$/i.test(field.key)) continue;
      if (!edits[field.nodeId]) edits[field.nodeId] = {};
      edits[field.nodeId][field.key] = promptText;
      writable += 1;
    }
    if (!writable) {
      throw new Error("工作流里没有可写入的文本提示词字段（可能是下拉选项或只有系统槽），无法注入提示词。请换一个含正向提示词输入的工作流。");
    }
    return helper.applyEdits(prompt, edits);
  }

  // 上传参考图到 ComfyUI（图片/视频都走 /upload/image，靠扩展名区分），返回 {name,subfolder,type}。
  async function comfyUploadImage(blob, name, profile) {
    const base = normalizeComfyUrl(profile.baseUrl);
    const form = new FormData();
    form.append("image", blob, name);
    const response = await fetch(`${COMFY_PROXY}upload/image?base=${encodeURIComponent(base)}`, {
      method: "POST", headers: comfyHeaders(profile), body: form, mode: "same-origin",
    });
    const text = await response.text();
    let payload = null;
    try { payload = JSON.parse(text); } catch (_) { payload = null; }
    if (!response.ok) throw new Error(`上传参考图失败 HTTP ${response.status}`);
    if (!payload?.name) throw new Error("ComfyUI 上传没返回文件名，无法注入参考图。");
    return { name: payload.name, subfolder: payload.subfolder || "", type: payload.type || "input" };
  }

  // 自定义素材加载器（DTUNG 的 DT_LoadImagePlus/DT_BatchImageLoader/DT_Subfolder 等，
  // 从自带素材目录喂图、不接上传文件名）：识别到就放行，不拦、也不硬塞。
  const MEDIA_BUNDLE_NODE_RE = /mediabundle|DT_LoadImagePlus|DT_BatchImageLoader|DT_Subfolder/i;
  function hasMediaBundleNode(promptObj) {
    return Object.values(promptObj || {}).some((n) => MEDIA_BUNDLE_NODE_RE.test(String(n?.class_type || "")));
  }

  // DT_MediaLoader 的 media_state 是 JSON 串 {"images":[{"filename":...}],...}，
  // filename 按 ComfyUI input 目录解析——而 /upload/image 正落该目录，故把上传文件名
  // 写进 media_state.images 即可真喂参考图（保留原 audios/videos，只覆写 images，上限 9）。
  function applyDtMediaState(promptObj, uploaded) {
    const node = Object.values(promptObj || {}).find((n) => /^DT_MediaLoader$/i.test(String(n?.class_type || "")));
    if (!node?.inputs) return false;
    // media_state 若是连线来的（数组＝link），不覆写，免得拆线。
    if (Array.isArray(node.inputs.media_state)) return false;
    let state = {};
    try { const p = JSON.parse(node.inputs.media_state || "{}"); if (p && typeof p === "object" && !Array.isArray(p)) state = p; } catch (_) { state = {}; }
    state.images = uploaded.slice(0, 9).map((ref) => ({ filename: ref.subfolder ? `${ref.subfolder}/${ref.name}` : ref.name }));
    node.inputs.media_state = JSON.stringify(state);
    return true;
  }

  // 把上传后的文件名写进工作流里的图片输入节点：LoadImage 类按顺序填多槽；
  // DT_MediaLoader 写进 media_state.images；其余自带素材加载器放行不注入。
  function applyRefImages(promptObj, uploaded) {
    const loadNodes = Object.entries(promptObj || {}).filter(([, n]) => /loadimage/i.test(String(n?.class_type || "")));
    uploaded.forEach((ref, i) => {
      const target = loadNodes[Math.min(i, loadNodes.length - 1)];
      if (!target) return;
      const [, node] = target;
      const field = node.inputs && "image" in node.inputs ? "image" : Object.keys(node.inputs || {})[0] || "image";
      node.inputs[field] = ref.subfolder ? `${ref.subfolder}/${ref.name}` : ref.name;
    });
    if (loadNodes.length) return true;
    if (applyDtMediaState(promptObj, uploaded)) return true;
    if (hasMediaBundleNode(promptObj)) return true;
    return uploaded.length > 0;
  }

  function comfyViewUrl(base, item) {
    const params = new URLSearchParams({
      filename: String(item.filename || ""),
      type: String(item.type || "output"),
      subfolder: String(item.subfolder || ""),
      rand: String(Math.random()),
      base: normalizeComfyUrl(base),
    });
    return `${COMFY_PROXY}view?${params.toString()}`;
  }

  async function comfyDownload(viewUrl, signal) {
    const response = await fetch(viewUrl, { mode: "same-origin", cache: "no-store", signal });
    if (!response.ok) throw new Error(`下载 ComfyUI 视频失败 HTTP ${response.status}`);
    const blob = await response.blob();
    if (blob.size === 0) throw new Error("下载到的视频为空。");
    return blob;
  }

  // 出片（ComfyUI）：读工作流 → 注入提示词（+ 上传参考图进 LoadImage 槽）→ 提交 → 轮询 → 取视频输出。
  // 工作流参数覆写：枚举/上限/注入与 story-img 同机制（LABELS/cap 从 IMG 借，避免两份漂移）。
  async function comfyWorkflowFields(workflowPath) {
    const img = window.__MS_STORY_IMG__;
    if (!img?.comfyWorkflowFields) throw new Error("出图模块未加载（comfy 参数面板依赖它）。");
    return img.comfyWorkflowFields(workflowPath);
  }

  async function generateVideoComfy({ prompt, images = [], workflowPath, signal, paramEdits } = {}) {
    const helper = COMFY_HELPER();
    if (!helper) throw new Error("ComfyUI 工作流转换器未加载，请刷新页面（story 页需加载 comfy-workflow.js）。");
    const cfg = comfyConfig();
    if (!cfg.ready) throw new Error(`ComfyUI 未就绪（缺：${cfg.missing.join("、")}）。`);
    if (!workflowPath) throw new Error("没有选中 ComfyUI 视频工作流，请先在画布 ComfyUI 设置里勾选一个出视频的工作流。");
    const base = cfg.base;
    const headers = comfyHeaders(cfg.profile);

    const basePrompt = await comfyReadWorkflow(base, cfg.key, workflowPath);
    if (images.length) {
      const uploaded = [];
      for (let i = 0; i < images.length; i++) {
        const blob = images[i];
        uploaded.push(await comfyUploadImage(blob, `ms_ref_${Date.now()}_${i}.png`, cfg.profile));
      }
      // 传了图但工作流没有图片输入节点＝静默丢参考图，明确报错（不假装成功）。
      if (!applyRefImages(basePrompt, uploaded)) {
        throw new Error(`已上传 ${uploaded.length} 张参考图，但这个工作流里没有图片输入节点（LoadImage 类）可接——给工作流补 LoadImage 节点，或把该镜模式设成 base 走纯文生视频。`);
      }
    }
    const finalPrompt = (() => {
      let fp = injectPrompt(basePrompt, String(prompt || ""));
      const img = window.__MS_STORY_IMG__;
      if (paramEdits && Object.keys(paramEdits).length && img?.capWfEdits) {
        fp = helper.applyEdits(fp, img.capWfEdits(paramEdits));
      }
      return fp;
    })();

    const submitResp = await fetch(`${COMFY_PROXY}prompt?base=${encodeURIComponent(base)}`, {
      method: "POST", headers, body: JSON.stringify({ prompt: finalPrompt }), signal, mode: "same-origin",
    });
    const submitText = await submitResp.text();
    let submitPayload = null;
    try { submitPayload = JSON.parse(submitText); } catch (_) { submitPayload = null; }
    if (!submitResp.ok) {
      const msg = submitPayload?.node_errors ? JSON.stringify(submitPayload.node_errors).slice(0, 200) : `HTTP ${submitResp.status}`;
      throw new Error(`ComfyUI 提交失败：${msg}`);
    }
    const promptId = submitPayload?.prompt_id;
    if (!promptId) throw new Error("ComfyUI 没有返回任务编号，无法跟踪结果。");

    const deadline = Date.now() + COMFY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error("已停止出片。");
      await sleep(COMFY_POLL_MS, signal);
      const historyResp = await fetch(
        `${COMFY_PROXY}history/${encodeURIComponent(promptId)}?base=${encodeURIComponent(base)}`,
        { method: "GET", headers, signal, mode: "same-origin" },
      );
      const historyText = await historyResp.text();
      let history = null;
      try { history = JSON.parse(historyText); } catch (_) { history = null; }
      if (!historyResp.ok) throw new Error(history?.error || `HTTP ${historyResp.status}`);
      const entry = history?.[promptId];
      if (!entry) continue;
      if (entry.status?.status_str === "error") {
        const messages = Array.isArray(entry.status?.messages) ? entry.status.messages : [];
        let text = "";
        for (const m of messages) {
          const detail = Array.isArray(m) ? m[1] : null;
          text = detail?.exception_message || detail?.message || (typeof m === "string" ? m : "") || text;
        }
        throw new Error(text || "ComfyUI 执行失败");
      }
      const outputs = helper.collectOutputs(entry);
      const video = (outputs.videos || [])[0]
        || (outputs.images || []).find((o) => /\.(mp4|webm|mov|mkv|gif)$/i.test(String(o.filename || "")));
      if (video) {
        const blob = await comfyDownload(comfyViewUrl(base, video), signal);
        return { blob, mime: blob.type || "video/mp4" };
      }
      if (entry.status?.status_str === "success" && !video) {
        throw new Error("ComfyUI 执行成功但没出视频（检查工作流末端是否接了 SaveVideo / VHS_VideoCombine 等输出节点）。");
      }
    }
    throw new Error(`ComfyUI 出视频超时（任务 ${promptId}）。`);
  }

  window.__MS_STORY_VIDEO__ = {
    videoReady, resolveVideoConfig, videoTransits, transitDefaultModel, activeVideoProfile,
    generateVideo, comfyVideoWorkflows, generateVideoComfy, comfyWorkflowFields, comfyConfig, comfyReady,
    // 结果下载复用 story-img 的 resultToBlob（{blob}/{dataUrl}/{url} 三态已覆盖视频）。
    resultToBlob: (result, signal) => {
      const img = IMG();
      if (!img) throw new Error("出图/下载层 story-img.js 未加载。");
      return img.resultToBlob(result, signal);
    },
  };
})();
