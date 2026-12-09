(() => {
  "use strict";

  // 音频胶水（motion 域）：唯一碰 AudioContext 的一层，只做浏览器才能做的解码/切片/波形。
  // PCM→WAV 与「起-止→样本区间」的纯数学在 motion-map.js（pcmToWav/sampleRange），可离线测；
  // 这里只留不可 node 测的解码胶水。任何解码失败都 throw 中文，绝不静默返回空。
  //
  // 关键事实（已核实）：decodeAudioData 在 suspended 的 AudioContext 上即可工作，不需要用户手势，
  //   所以作品打开时就能把整条原音频解好备用（canvas/upload-media-patch.js:146 computeWaveform 同款）。
  // 大文件不一次性切所有段 WAV（一首歌解码后 48k 立体 float 约 20MB/分钟）：按段懒切，生成那一段才切。

  const M = () => window.__MS_MOTION_MAP__;

  let ctx = null;
  function audioCtx() {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) throw new Error("当前浏览器不支持 Web Audio，无法解码音频切片。请用最新版 Chrome / Edge。");
    if (!ctx) ctx = new Ctor();
    return ctx;
  }

  // Blob/File → AudioBuffer。失败给「转 44.1k WAV/MP3 再试」出路，不静默。
  // 目标浏览器只有 Chrome/Edge（File System Access API 已限定），decodeAudioData 的 Promise 版稳。
  async function decodeBlob(blob) {
    if (!blob || !blob.size) throw new Error("音频为空，重新选一条音轨。");
    const buffer = await blob.arrayBuffer();
    const ac = audioCtx();
    try {
      return await ac.decodeAudioData(buffer);
    } catch (err) {
      throw new Error(`音频解码失败：${err?.message || err}。把这轨转成 44.1kHz 的 WAV 或 MP3 再导入试试。`);
    }
  }

  // 只想拿总时长 T（大文件不整段解码备用时）：优先 decodeBlob().duration，退 <audio> loadedmetadata。
  async function probeDuration(file) {
    try {
      const buf = await decodeBlob(file);
      return round1(buf.duration);
    } catch (_) {
      return await new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const a = new Audio();
        a.preload = "metadata";
        a.addEventListener("loadedmetadata", () => {
          const d = Number.isFinite(a.duration) ? round1(a.duration) : 0;
          URL.revokeObjectURL(url);
          if (d > 0) resolve(d); else reject(new Error("读不到音频时长，手动填总时长 T。"));
        });
        a.addEventListener("error", () => { URL.revokeObjectURL(url); reject(new Error("读不到音频时长，手动填总时长 T。")); });
        a.src = url;
      });
    }
  }

  // AudioBuffer → 本段起-止的 WAV Blob（喂 ComfyUI 音频槽）。mono 默认合一路（多数对口型节点要单声道）。
  async function sliceToWavBlob(buffer, from, to, opts = {}) {
    const map = M();
    if (!map) throw new Error("切段引擎 motion-map.js 未加载。");
    const { start, end, frames } = map.sampleRange(buffer.duration, from, to, buffer.sampleRate);
    if (frames <= 0) throw new Error(`本段 ${from}-${to} 秒落在音频范围外，没有样本可切。`);
    const channels = [];
    for (let c = 0; c < buffer.numberOfChannels; c += 1) channels.push(buffer.getChannelData(c).subarray(start, end));
    const pcm = map.pcmToWav(channels, buffer.sampleRate, { mono: opts.mono !== false });
    return new Blob([pcm], { type: "audio/wav" });
  }

  // 切片落盘文件名（ms_seg_<段ID>_<起>-<止>.wav）；wav 在 ComfyUI 音频扩展名白名单内。
  function sliceFileName(segId, from, to) {
    return `ms_seg_${segId}_${from}-${to}.wav`;
  }

  // 波形峰值（72 桶）：抄 canvas/upload-media-patch.js:146，只读显示供对准气口。解码失败退 undefined。
  const BUCKETS = 72;
  async function computeWaveform(blob) {
    try {
      const buf = await decodeBlob(blob);
      const ch = buf.getChannelData(0);
      const step = Math.floor(ch.length / BUCKETS) || 1;
      const out = [];
      for (let i = 0; i < BUCKETS; i += 1) {
        const s = i * step, e = Math.min(s + step, ch.length);
        let peak = 0;
        for (let j = s; j < e; j += 1) peak = Math.max(peak, Math.abs(ch[j]));
        out.push(Number(peak.toFixed(3)));
      }
      return out;
    } catch (_) {
      return undefined; // 解码失败交界面平条兜底，不报错（波形只是辅助）
    }
  }

  function round1(n) { return Math.round(Number(n) * 10) / 10; }

  // 驱动视频时长（动作迁移：一段一条驱动视频，段时长直接取该视频时长）。
  // 不整段解码——只要 metadata 里的 duration，几十 MB 的视频解码纯浪费。
  async function probeVideoDuration(file) {
    return await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const v = document.createElement("video");
      v.preload = "metadata";
      v.addEventListener("loadedmetadata", () => {
        const d = Number.isFinite(v.duration) ? round1(v.duration) : 0;
        URL.revokeObjectURL(url);
        if (d > 0) resolve(d);
        else reject(new Error(`读不到「${file.name || "这条视频"}」的时长（可能是编码不被浏览器支持）。转成 H.264 MP4 再导入。`));
      });
      v.addEventListener("error", () => {
        URL.revokeObjectURL(url);
        reject(new Error(`读不到「${file.name || "这条视频"}」的时长（可能是编码不被浏览器支持）。转成 H.264 MP4 再导入。`));
      });
      v.src = url;
    });
  }

  window.__MS_MOTION_AUDIO__ = {
    decodeBlob, probeDuration, probeVideoDuration, sliceToWavBlob, sliceFileName, computeWaveform,
  };
})();
