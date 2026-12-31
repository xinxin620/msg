// 音色库 TTS 协议层：把画布 voice-api-patch 的三协议（MiniMax/Gemini/OpenAI speech）
// 抽成零依赖、可在独立 frame 直用的合成入口，配置与画布同源——只读不改写。
// 硬边界：本页不另存一套 API 配置，profile 一律来自 localStorage 键 `manshiguang:canvas-voice-api-profiles`；
// 新增/换 Key 仍去 设置→API 设置。拒绝一律 throw Error(中文)，绝不静默返回空。
// 画布那份靠劫持 bundle 的 fetch 生效，本页用不上，只需它的 profile 结构 + 协议 body/解析。
(() => {
  "use strict";

  const VOICE_PROFILES_KEY = "manshiguang:canvas-voice-api-profiles";
  const API_PROFILES_KEY = "manshiguang:canvas-api-profiles"; // 云雾卡 Key 留空时回退图片 API 同把 Key
  const CANVAS_SETTINGS_KEY = "canvas-api-settings";
  const BUILTIN_ID = "yunwu";
  const DEFAULT_BASE_URL = "https://api.openlux.ai/v1";
  const PROXY_PREFIX = "/__textapi/";
  const GEMINI_DEFAULT_VOICE = "Kore";
  const OPENAI_DEFAULT_VOICE = "alloy";
  const innerFetch = window.fetch.bind(window);

  /* ---------- 配置读取（与画布同键，只读） ---------- */
  function readProfiles() {
    try {
      const stored = JSON.parse(window.localStorage.getItem(VOICE_PROFILES_KEY) || "null");
      const list = Array.isArray(stored?.profiles) ? stored.profiles : [];
      const activeId = list.some((p) => p && p.id === stored.activeId) ? stored.activeId : (list[0]?.id || BUILTIN_ID);
      return { activeId, profiles: list.filter((p) => p && typeof p === "object") };
    } catch (_) {
      return { activeId: BUILTIN_ID, profiles: [] };
    }
  }
  function profileFor(id) {
    const { profiles } = readProfiles();
    return profiles.find((p) => p.id === id) || null;
  }
  function activeProfile() {
    const { activeId, profiles } = readProfiles();
    return profiles.find((p) => p.id === activeId) || profiles[0] || null;
  }
  // 云雾卡允许 Key 留空：回退画布图片 API 的云雾密钥（独立 frame 拿不到 bundle 运行时 store，只走 localStorage）。
  function voiceKey(profile) {
    const own = String(profile?.apiKey || "").trim();
    if (own) return own;
    if (!profile?.builtin && profile?.id !== BUILTIN_ID) return "";
    try {
      const raw = window.localStorage.getItem(API_PROFILES_KEY);
      const list = raw ? JSON.parse(raw)?.profiles : null;
      const k = Array.isArray(list) ? String(list.find((p) => p?.id === BUILTIN_ID)?.apiKey || "").trim() : "";
      if (k) return k;
    } catch (_) {}
    try {
      const raw = window.localStorage.getItem(CANVAS_SETTINGS_KEY);
      const vc = raw ? JSON.parse(raw)?.state?.vendorConfigs : null;
      return String(vc?.[BUILTIN_ID]?.apiKey || vc?.minimax?.apiKey || "").trim();
    } catch (_) {
      return "";
    }
  }
  function normalizeBaseUrl(raw) {
    const text = String(raw || "").trim();
    if (!text) return "";
    try {
      const url = new URL(text);
      const path = url.pathname
        .replace(/\/v1\/chat\/completions$/i, "")
        .replace(/\/t2a_v2\/?$/i, "")
        .replace(/\/v1\/audio\/speech\/?$/i, "")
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
  function effectiveBase(profile) {
    return normalizeBaseUrl(profile?.baseUrl) || (profile?.builtin || profile?.id === BUILTIN_ID ? normalizeBaseUrl(DEFAULT_BASE_URL) : "");
  }
  function apiRoot(base) {
    const n = normalizeBaseUrl(base);
    if (!n) return "";
    return /\/v\d+(?:beta\d*)?$/i.test(n) ? n : n + "/v1";
  }

  /* ---------- 网络：直连失败回退本机 /__textapi/ 转发 ---------- */
  async function requestUpstream(url, init) {
    let directError = null;
    try {
      return await innerFetch(url, init);
    } catch (error) {
      directError = error;
    }
    const proxied = `${PROXY_PREFIX}proxy?url=${encodeURIComponent(url)}`;
    let response;
    try {
      response = await innerFetch(proxied, { ...init, mode: "same-origin" });
    } catch (proxyError) {
      throw new Error(`请求失败：${directError?.message || directError}；本机转发同样失败（${proxyError?.message || proxyError}），请确认 start.bat 已启动。`);
    }
    if (response.status === 404) {
      const text = await response.clone().text().catch(() => "");
      if (text.includes("接口不存在")) throw new Error("本机 server.py 还是旧版本，未包含 API 转发接口，请重启 start.bat 后再试。");
    }
    return response;
  }
  function jsonHeaders(key, accept) {
    return { "Content-Type": "application/json", Accept: accept || "application/json", Authorization: "Bearer " + key };
  }
  async function failureText(response) {
    const text = await response.text().catch(() => "");
    try {
      const p = JSON.parse(text);
      const msg = p?.error?.message || p?.base_resp?.status_msg || p?.message || p?.detail || "";
      if (msg) return `HTTP ${response.status}：${String(msg).slice(0, 200)}`;
    } catch (_) {}
    return `HTTP ${response.status}：${String(text || "").slice(0, 200)}`;
  }

  /* ---------- 字节/编解码 ---------- */
  function hexToBytes(hex) {
    const t = String(hex || "").replace(/[^0-9a-f]/gi, "");
    const b = new Uint8Array(Math.floor(t.length / 2));
    for (let i = 0; i < b.length; i += 1) b[i] = parseInt(t.slice(i * 2, i * 2 + 2), 16);
    return b;
  }
  function base64ToBytes(v) {
    const bin = window.atob(String(v || ""));
    const b = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) b[i] = bin.charCodeAt(i);
    return b;
  }
  function mimeToFormat(mime) {
    const t = String(mime || "").toLowerCase();
    if (t.includes("wav")) return "wav";
    if (t.includes("ogg")) return "ogg";
    if (t.includes("flac")) return "flac";
    if (t.includes("m4a") || t.includes("mp4")) return "m4a";
    if (t.includes("aac")) return "aac";
    return "mp3";
  }
  function formatMime(fmt) {
    return { wav: "audio/wav", ogg: "audio/ogg", flac: "audio/flac", m4a: "audio/mp4", aac: "audio/aac", mp3: "audio/mpeg" }[fmt] || "audio/mpeg";
  }
  // 按文件头识别容器；裸 PCM 补 WAV 头（Gemini 原生 24k 单声道）。
  function sniffFormat(bytes) {
    const ascii = String.fromCharCode(...bytes.slice(0, 4));
    if (ascii === "RIFF") return "wav";
    if (ascii === "OggS") return "ogg";
    if (ascii === "fLaC") return "flac";
    if (ascii === "ID3" || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return "mp3";
    return null;
  }
  function wrapPcmToWav(pcm, rate, ch) {
    const r = rate || 24000, c = ch || 1;
    const out = new Uint8Array(44 + pcm.length);
    const dv = new DataView(out.buffer);
    const ascii = (off, s) => { for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i); };
    ascii(0, "RIFF"); dv.setUint32(4, 36 + pcm.length, true); ascii(8, "WAVE");
    ascii(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, c, true);
    dv.setUint32(24, r, true); dv.setUint32(28, r * c * 2, true); dv.setUint16(32, c * 2, true); dv.setUint16(34, 16, true);
    ascii(36, "data"); dv.setUint32(40, pcm.length, true);
    out.set(pcm, 44);
    return out;
  }
  async function fetchAudioBytes(url, key) {
    const resp = await requestUpstream(url, { method: "GET", headers: key ? { Authorization: "Bearer " + key } : {}, credentials: "omit" });
    if (!resp.ok) throw new Error("音频下载失败 HTTP " + resp.status);
    const buf = await resp.arrayBuffer();
    if (!buf.byteLength) throw new Error("音频下载为空");
    const bytes = new Uint8Array(buf);
    const fmt = sniffFormat(bytes);
    if (fmt) return { bytes, format: fmt };
    return { bytes: wrapPcmToWav(bytes, 24000, 1), format: "wav" };
  }

  /* ---------- 协议一：MiniMax /t2a_v2（响应 data.audio＝hex） ---------- */
  function geminiVoice(v) { const t = String(v || "").trim(); return /^[A-Z][A-Za-z]+$/.test(t) ? t : GEMINI_DEFAULT_VOICE; }
  function openaiVoice(v) { const t = String(v || "").trim(); return /^[a-z][a-z0-9_-]{1,31}$/i.test(t) && !/^zh$/i.test(t) ? t : OPENAI_DEFAULT_VOICE; }

  async function tryMiniMax(ctx) {
    const voiceSetting = { voice_id: ctx.voice || "Chinese (Mandarin)_Reliable_Executive", speed: ctx.speed, vol: ctx.vol, pitch: ctx.pitch };
    if (ctx.emotion) voiceSetting.emotion = ctx.emotion; // 实测 openlux 网关透传生效（happy 使同句时长+37%）
    const body = {
      model: ctx.model,
      text: ctx.text,
      stream: false,
      voice_setting: voiceSetting,
      audio_setting: { sample_rate: ctx.sampleRate, bitrate: 128000, format: "mp3" },
      output_format: "hex",
    };
    const origin = (() => { try { return new URL(ctx.root).origin; } catch (_) { return ""; } })();
    const urls = [];
    if (/openlux\.ai/i.test(origin)) urls.push(origin + "/minimax/v1/t2a_v2");
    urls.push(ctx.root + "/t2a_v2");
    let response = null, lastError = "";
    for (const endpoint of [...new Set(urls)]) {
      response = await requestUpstream(endpoint, { method: "POST", headers: jsonHeaders(ctx.key), body: JSON.stringify(body), credentials: "omit" });
      if (response.status === 404) { lastError = "MiniMax " + (await failureText(response)); continue; }
      break;
    }
    if (!response) return { ok: false, error: lastError || "MiniMax 无可用端点。" };
    if (!response.ok) return { ok: false, error: "MiniMax " + (await failureText(response)) };
    let data = null;
    try { data = await response.json(); } catch (_) { return { ok: false, error: "MiniMax 返回内容不是 JSON。" }; }
    if (data?.base_resp?.status_code && data.base_resp.status_code !== 0) return { ok: false, error: "MiniMax：" + (data.base_resp.status_msg || "生成失败") };
    const hex = typeof data?.data?.audio === "string" ? data.data.audio.trim() : "";
    if (!hex) return { ok: false, error: "MiniMax 没有返回音频数据。" };
    return { ok: true, bytes: hexToBytes(hex), format: data?.extra_info?.audio_format || "mp3" };
  }

  /* ---------- 协议二：Gemini 原生 generateContent（inlineData＝base64） ---------- */
  async function tryGemini(ctx) {
    const origin = (() => { try { return new URL(ctx.root).origin; } catch (_) { return ""; } })();
    const model = String(ctx.model || "").replace(/^models\//i, "");
    if (!origin || !model) return { ok: false, error: "缺少 Gemini 端点或模型名。" };
    const voice = ctx.voice || geminiVoice(ctx.minimaxVoice);
    const url = origin + "/v1beta/models/" + encodeURIComponent(model) + ":generateContent";
    let lastError = "";
    for (const nested of [false, true]) {
      const generationConfig = { responseModalities: ["AUDIO"] };
      const voiceConfig = { prebuiltVoiceConfig: { voiceName: voice } };
      if (nested) generationConfig.speechConfig = { voiceConfig }; else generationConfig.voiceConfig = voiceConfig;
      const response = await requestUpstream(url, {
        method: "POST", headers: jsonHeaders(ctx.key),
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: ctx.text }] }], generationConfig }), credentials: "omit",
      });
      if (!response.ok) { lastError = "Gemini " + (await failureText(response)); continue; }
      let data = null;
      try { data = await response.json(); } catch (_) { lastError = "Gemini 返回内容不是 JSON。"; continue; }
      const parts = data?.candidates?.[0]?.content?.parts;
      if (Array.isArray(parts)) {
        for (const part of parts) {
          const inline = part?.inlineData || part?.inline_data;
          const d = typeof inline?.data === "string" ? inline.data.trim() : "";
          if (d) return { ok: true, bytes: base64ToBytes(d), format: mimeToFormat(inline?.mimeType || inline?.mime_type || "") };
        }
      }
      // 网关信封兜底
      const env = pickAudioFromEnvelope(data);
      if (env) {
        try {
          if (env.base64) { const b = base64ToBytes(env.base64); const f = sniffFormat(b); return { ok: true, bytes: f ? b : wrapPcmToWav(b, 24000, 1), format: f || "wav" }; }
          const fetched = await fetchAudioBytes(env.url, ctx.key);
          return { ok: true, bytes: fetched.bytes, format: fetched.format };
        } catch (e) { lastError = "Gemini 信封里有音频但取回失败：" + ((e && e.message) || e); continue; }
      }
      lastError = "Gemini 没有返回音频数据。";
    }
    return { ok: false, error: lastError || "Gemini 生成失败。" };
  }

  /* ---------- 协议四：Qwen 语音（千问AI平台 Token Plan，实测 2026-12-31 出音） ----------
     正门＝POST <origin>/api/v1/services/audio/tts/SpeechSynthesizer，body {model, input:{text,voice,format,sample_rate,rate,pitch,volume,instruction}}；
     响应 output.audio.url（OSS 时效链接，跨域走 /__textapi 转发下载）。chat/completions 挂 TTS 是歧途（voice 一律 invalid）。
     音色名须与模型匹配（表见 assets/qwen-voices.json，文档同源）；「基础音色」ID＝<模型名>-<后缀>。 */
  function isQwenModel(model) {
    const m = String(model || "").toLowerCase();
    return m.includes("qwen-audio") || m.includes("qwen-tts") || m.includes("cosyvoice");
  }
  const QWEN_DEFAULT_VOICES = { "qwen-audio-3.0-tts-plus": "longanlingxin", "qwen-audio-3.0-tts-flash": "longanfengyue", "qwen-audio-4-tts": "longanlingxin_v4" };
  const QWEN_EMOTION_INSTR = { happy: "请用开心的语气说。", sad: "请用悲伤的语气说。", angry: "请用愤怒的语气说。", fearful: "请用害怕的语气说。", disgusted: "请用厌恶的语气说。", surprised: "请用惊讶的语气说。", neutral: "请用平静的语气说。" };
  async function tryQwen(ctx) {
    let origin = "";
    try { origin = new URL(effectiveBase(ctx.profile)).origin; } catch (_) { /* 配置里是坏 URL */ }
    if (!origin) return { ok: false, error: "缺少接口地址。" };
    const voice = String(ctx.voice || "").trim() || QWEN_DEFAULT_VOICES[String(ctx.model || "").trim()] || "";
    if (!voice) return { ok: false, error: `模型「${ctx.model}」没有默认音色——在卡上「音色→手输」填该模型的音色名（平台文档《Qwen-Audio-TTS 音色列表》可查）。` };
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    const input = {
      text: ctx.text, voice, format: "mp3",
      sample_rate: [8000, 12000, 16000, 22050, 24000, 44100, 48000].includes(Number(ctx.sampleRate)) ? Number(ctx.sampleRate) : 24000,
      rate: clamp(Number(ctx.speed) || 1, 0.5, 2),
      volume: clamp(Math.round((Number(ctx.vol) || 1) * 50), 0, 100),
    };
    // MiniMax 的 pitch 是半音（±12 档），Qwen 是倍率 0.5~2.0：0＝默认，其余折算倍率
    const pitch = Number(ctx.pitch) || 0;
    if (pitch) input.pitch = clamp(1 + pitch / 24, 0.5, 2);
    // 千问 instruction 上限 100 字符（汉字计 2）：按权重截断，别把超限部分交给网关静默丢
    const wt = (s) => [...s].reduce((n, ch) => n + (/[㐀-䶿一-鿿぀-ヿ가-힯]/.test(ch) ? 2 : 1), 0);
    const rawInstr = String(ctx.instruction || "").trim() || QWEN_EMOTION_INSTR[String(ctx.emotion || "").trim()] || "";
    if (rawInstr) {
      let cut = "";
      for (const ch of rawInstr) { if (wt(cut + ch) > 100) break; cut += ch; }
      input.instruction = cut;
    }
    const response = await requestUpstream(origin + "/api/v1/services/audio/tts/SpeechSynthesizer", { method: "POST", headers: jsonHeaders(ctx.key), body: JSON.stringify({ model: ctx.model, input }), credentials: "omit" });
    if (!response.ok) {
      const t = await failureText(response);
      if (/voice is invalid/i.test(t)) return { ok: false, error: `Qwen 网关不认识音色「${voice}」——音色必须属于当前模型，到平台文档《Qwen-Audio-TTS 音色列表》换名重试。` };
      return { ok: false, error: "Qwen " + t };
    }
    let data = null;
    try { data = await response.json(); } catch (_) { return { ok: false, error: "Qwen 返回内容不是 JSON。" }; }
    const audio = data?.output?.audio || {};
    if (audio.data) {
      const b = base64ToBytes(String(audio.data));
      const f = sniffFormat(b);
      return { ok: true, bytes: f ? b : wrapPcmToWav(b, 24000, 1), format: f || "wav" };
    }
    if (audio.url) {
      try { const fetched = await fetchAudioBytes(audio.url, ""); return { ok: true, bytes: fetched.bytes, format: fetched.format }; }
      catch (e) { return { ok: false, error: `Qwen 音频下载失败（${e?.message || e}）——URL 有时效，重试即可。` }; }
    }
    return { ok: false, error: "Qwen 没有返回音频数据（200 但 output.audio 为空）。" };
  }

  /* ---------- 协议三：OpenAI /v1/audio/speech（响应即二进制） ---------- */
  async function tryOpenAi(ctx) {
    const base = apiRoot(effectiveBase(ctx.profile));
    if (!base) return { ok: false, error: "缺少接口地址。" };
    const voice = ctx.voice || openaiVoice(ctx.minimaxVoice);
    const body = { model: ctx.model, input: ctx.text, voice, speed: ctx.speed };
    const response = await requestUpstream(base + "/audio/speech", { method: "POST", headers: jsonHeaders(ctx.key, "audio/*"), body: JSON.stringify(body), credentials: "omit" });
    if (!response.ok) return { ok: false, error: "[OI] 语音 " + (await failureText(response)) };
    const type = response.headers.get("Content-Type") || "";
    const buf = await response.arrayBuffer();
    if (!buf.byteLength) return { ok: false, error: "[OI] 语音没有返回音频数据。" };
    return { ok: true, bytes: new Uint8Array(buf), format: mimeToFormat(type) };
  }
  function pickAudioFromEnvelope(payload) {
    const raw = payload?.data;
    const items = Array.isArray(raw) ? raw : (raw && typeof raw === "object" ? [raw] : (typeof raw === "string" ? [raw] : []));
    for (const item of items) {
      if (typeof item === "string") { if (/^https?:/i.test(item)) return { url: item }; if (item.length > 64) return { base64: item }; continue; }
      if (!item || typeof item !== "object") continue;
      const b64 = item.b64_json || item.audio_base64 || item.audio || item.data;
      if (typeof b64 === "string" && b64.length > 64) return { base64: b64, mime: item.mime_type || item.mimeType };
      const url = item.url || item.audio_url || item.signed_url;
      if (typeof url === "string" && /^https?:/i.test(url)) return { url, mime: item.mime_type || item.mimeType };
    }
    return null;
  }

  // 按模型名决定尝试顺序（同 voice-api-patch 口径）。
  function protocolOrder(model) {
    const m = String(model || "").toLowerCase();
    if (m.includes("gemini")) return ["gemini", "minimax", "openai"];
    if (m.includes("eleven")) return ["openai", "minimax", "gemini"];
    if (m.includes("minimax") || m.includes("speech-") || m.includes("hailuo")) return ["minimax", "openai"];
    if (isQwenModel(m)) return ["qwen", "openai"]; // SpeechSynthesizer 正门，OpenAI 兼容口兜底
    return ["minimax", "gemini", "openai"];
  }
  const runners = { minimax: tryMiniMax, gemini: tryGemini, openai: tryOpenAi, qwen: tryQwen };

  /**
   * 合成一段语音。args = { profileId?, model?, voice?, text, speed=1, vol=1, pitch=0, sampleRate=24000, signal? }
   * → { blob:Blob, format:string, bytes:Uint8Array }。失败 throw Error(中文)。
   */
  async function synthesize(args) {
    const text = String(args?.text || "").trim();
    if (!text) throw new Error("试听文本为空，先写一句再点生成。");
    const profile = (args.profileId && profileFor(args.profileId)) || activeProfile();
    if (!profile) throw new Error("没有可用的语音 API 配置，先到 设置→API 设置 添加并启用一张。");
    const key = voiceKey(profile);
    if (!key) throw new Error(`语音配置「${profile.name || profile.id}」没有可用密钥（云雾卡可留空沿用图片 API 的云雾 Key）。`);
    const root = apiRoot(effectiveBase(profile));
    if (!root) throw new Error(`语音配置「${profile.name || profile.id}」缺少接口地址。`);
    // 兜底只认启用集（selected−disabled，缺省＝全启用）：禁用的模型不再被合成发出
    const __dis = new Set(Array.isArray(profile.disabledModels) ? profile.disabledModels : []);
    const __firstEnabled = (Array.isArray(profile.selectedModels) ? profile.selectedModels : []).find((m) => !__dis.has(m)) || "";
    const model = String(args.model || profile.voiceModel || __firstEnabled || "speech-2.8-hd").trim();
    const ctx = {
      profile, key, root, model, text,
      voice: String(args.voice || "").trim(),
      minimaxVoice: String(args.voice || profile.voiceName || "").trim(),
      emotion: String(args.emotion || "").trim(),
      instruction: String(args.instruction || "").trim(),
      speed: Number(args.speed) || 1, vol: Number(args.vol) || 1, pitch: Number(args.pitch) || 0,
      sampleRate: Number(args.sampleRate) || 24000,
    };
    const ctrl = args.signal;
    const errors = [];
    for (const name of protocolOrder(model)) {
      if (ctrl?.aborted) throw new Error("已停止。");
      try {
        const result = await runners[name](ctx);
        if (result.ok && result.bytes && result.bytes.length) {
          const format = result.format || "mp3";
          return { blob: new Blob([result.bytes], { type: formatMime(format) }), format, bytes: result.bytes };
        }
        if (result.error) errors.push(result.error);
      } catch (error) {
        if (ctrl?.aborted) throw new Error("已停止。");
        errors.push(`${name}：${error?.message || error}`);
      }
    }
    throw new Error(`语音生成失败（模型「${model || "未选定"}」）。${errors.join("；")}`);
  }

  /* ---------- AI 音色设计：MiniMax /voice_design（文字描述→新 voice_id+预览音） ---------- */
  // 实测（2026-12-31）：openlux 网关 /minimax/v1/voice_design→模型 MiniMax-Voice-Design，token 未开通时 403。
  // 成功响应：voice_id=`ttv-voice-…`，预览音在 **trial_audio**（hex，ID3 开头），非 demo_audio/preview_audio。
  function designModelError(status, text) {
    const t = String(text || "");
    if (status === 403 || /no access/i.test(t)) return "当前语音 Key 未开通「MiniMax-Voice-Design」模型——到 openlux 控制台给该令牌勾选此模型后重试（音色仍可用 预设/克隆/手输）。";
    if (status === 404) return "语音网关没有 voice_design 端点（直连与转发都 404）——仅 MiniMax 官方 Key 与 openlux 类网关支持。";
    return `voice_design HTTP ${status}：${t.slice(0, 160)}`;
  }
  async function designVoice(args) {
    const prompt = String(args?.prompt || "").trim();
    if (prompt.length < 10) throw new Error("音色描述太短——写清性别、年龄、音色气质（≥10 字），如「二十五六岁女性，清冷疏离，带书卷气」。");
    const profile = (args.profileId && profileFor(args.profileId)) || activeProfile();
    if (!profile) throw new Error("没有可用的语音 API 配置，先到 设置→API 设置 添加并启用一张。");
    // voice_design 是 MiniMax 专属端点：非 MiniMax/openlux 网关直接指路，不白跑一次请求
    if (!/minimax|openlux/i.test(String(profile.baseUrl || ""))) {
      throw new Error(`「AI 设计」仅 MiniMax（含 openlux 类网关）支持；当前配置「${profile.name || profile.id}」没有该端点。音色请改用 预设/手输。`);
    }
    const key = voiceKey(profile);
    if (!key) throw new Error(`语音配置「${profile.name || profile.id}」没有可用密钥。`);
    const root = apiRoot(effectiveBase(profile));
    if (!root) throw new Error(`语音配置「${profile.name || profile.id}」缺少接口地址。`);
    const origin = (() => { try { return new URL(root).origin; } catch (_) { return ""; } })();
    const voiceId = String(args.voiceId || "").trim();
    const body = {
      model: "voice-design", prompt,
      preview_text: String(args.previewText || "").trim(),
      audio_setting: { sample_rate: 24000, bitrate: 128000, format: "mp3" },
    };
    if (voiceId) body.voice_id = voiceId;
    const urls = [];
    if (/openlux\.ai/i.test(origin)) urls.push(origin + "/minimax/v1/voice_design");
    urls.push(root + "/voice_design");
    if (!/openlux\.ai/i.test(origin)) urls.push(origin + "/minimax/v1/voice_design");
    const ctrl = args.signal;
    let lastError = "";
    for (const endpoint of [...new Set(urls)]) {
      if (ctrl?.aborted) throw new Error("已停止。");
      let resp;
      try {
        resp = await requestUpstream(endpoint, { method: "POST", headers: jsonHeaders(key), body: JSON.stringify(body), credentials: "omit" });
      } catch (error) { lastError = `${error?.message || error}`; continue; }
      const raw = await resp.text().catch(() => "");
      if (!resp.ok) { lastError = designModelError(resp.status, raw); if (resp.status === 403) break; continue; }
      let data = null;
      try { data = JSON.parse(raw); } catch (_) { lastError = "voice_design 返回内容不是 JSON。"; continue; }
      if (data?.base_resp?.status_code && data.base_resp.status_code !== 0) { lastError = "MiniMax：" + (data.base_resp.status_msg || "设计失败"); continue; }
      const d = data?.data || data;
      const newId = String(d?.voice_id || d?.input?.voice_id || data?.voice_id || "").trim();
      if (!newId) { lastError = "voice_design 没有返回新音色 ID。"; continue; }
      const audioRaw = d?.trial_audio || d?.demo_audio || d?.preview_audio || d?.audio || "";
      let blob = null, format = "mp3";
      if (typeof audioRaw === "string" && audioRaw.length > 64) {
        let bytes = /^[0-9a-f\s]+$/i.test(audioRaw.slice(0, 32)) ? hexToBytes(audioRaw) : base64ToBytes(audioRaw);
        const sniffed = sniffFormat(bytes);
        if (!sniffed) { bytes = wrapPcmToWav(bytes, 24000, 1); format = "wav"; } else format = sniffed;
        blob = new Blob([bytes], { type: formatMime(format) });
      } else if (/^https?:/i.test(String(audioRaw))) {
        const fetched = await fetchAudioBytes(audioRaw, key).catch(() => null);
        if (fetched) { blob = new Blob([fetched.bytes], { type: formatMime(fetched.format) }); format = fetched.format; }
      }
      return { voiceId: newId, blob, format };
    }
    throw new Error(`音色设计失败：${lastError || "端点都不可用。"}`);
  }

  /**
   * 列该配置可用的真实音色（仅 elevenlabs/OpenAI 风格端点；MiniMax 系统音色无列点端点）。
   * → [{id,name}]，探不到返回空表（调用方回落预设清单，不报错）。
   */
  async function listRemoteVoices(profileId) {
    const profile = (profileId && profileFor(profileId)) || activeProfile();
    if (!profile) return [];
    const key = voiceKey(profile);
    const root = apiRoot(effectiveBase(profile));
    if (!root || !key) return [];
    const origin = (() => { try { return new URL(root).origin; } catch (_) { return ""; } })();
    const candidates = [root + "/voices", origin + "/elevenlabs/v1/voices", origin + "/v1/elevenlabs/voices"];
    for (const url of candidates) {
      try {
        const resp = await requestUpstream(url, { method: "GET", headers: jsonHeaders(key), credentials: "omit" });
        if (!resp.ok) continue;
        const parsed = await resp.json().catch(() => null);
        const list = Array.isArray(parsed) ? parsed : (parsed?.voices || parsed?.data || []);
        const voices = (Array.isArray(list) ? list : []).slice(0, 80).map((v) => ({
          id: String(v?.voice_id || v?.id || v?.name || "").trim(),
          name: String(v?.name || v?.id || "").trim(),
        })).filter((v) => v.id);
        if (voices.length) return voices;
      } catch (_) { /* 探不到静默，回落预设 */ }
    }
    return [];
  }

  window.__MS_VOICE_TTS__ = {
    VOICE_PROFILES_KEY, BUILTIN_ID,
    readProfiles, profileFor, activeProfile, voiceKey, effectiveBase, apiRoot,
    synthesize, designVoice, listRemoteVoices, formatMime, isQwenModel,
  };
})();
