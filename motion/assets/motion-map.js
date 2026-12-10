(() => {
  "use strict";

  // 切段引擎（数字人视频 / 对口型 + MV）：一条原音频 + SRT → 3–15 秒的段。
  // 规则权威 = liang-minimax-lipsync-prompt/references/srt-timing.md（仓库外，只读），逐条对齐：
  //   切点最多一位小数（不取整秒）；T 必收且不用 SRT 末条冒充；第一条起>约1s＝前奏；
  //   最后一条止<T＝尾奏、差<0.2 无尾奏、止>T 停下来问；硬气口(空隙≥1s)才落刀、连句(<1s)不拆；
  //   单段 3–15（<3 并邻段）；段与段无重叠无空洞；Σ段时长 = T；无 SRT 退回约 15 秒均分并标明。
  // 纯逻辑：不碰 DOM、不依赖全局，fs/render 都不吃，Node 里直接 require 即可测。
  // 全程用「十分之一秒」整数（deci）运算，避免 0.1+0.2 这类浮点漂移把 Σ=T 搞成 88.9999。

  const LIANGMV_HEAD = "liangmv:v1";
  const SEG_MIN = 3; // 秒
  const SEG_MAX = 15;
  const HARD_GAP = 1.0; // 硬气口阈值
  const FIRST_OFFSET = 1.0; // 第一条起 > 约 1s → 前奏
  const TAIL_EPS = 0.2; // 末条止 ≈ T 的容差
  const LONG_SENTENCE = 4.0; // ≥4s 段内可中切
  const SHORT_SENTENCE = 3.5; // ≤3.5s 段内不切

  /* ===== 时间刻度：秒 <-> deci（十分之一秒） ===== */
  function toDeci(sec) {
    return Math.round(Number(sec) * 10);
  }
  function fromDeci(d) {
    return Math.round(d) / 10;
  }
  // 一位小数；22.066 → 22.1（不是 22.066→22，也不是收成整秒）
  function roundSec(sec) {
    return fromDeci(toDeci(sec));
  }
  // 输出一位小数字符串，整数也带 .0 由调用方决定；liangmv 串里 89 就写 89（对齐文档示例）
  function fmtSec(sec) {
    const d = toDeci(sec);
    return d % 10 === 0 ? String(d / 10) : String(fromDeci(d));
  }

  /* ===== SRT / VTT 解析 ===== */
  // 00:00:11,500 / 00:00:11.500 / 01:02:03.456 / 02:03.4 → 秒
  // 小数位长度不固定：3 位＝毫秒(/1000)、2 位＝厘秒(/100)、1 位＝十分秒(/10)，一律按 10^位数 除。
  function parseTimestamp(raw) {
    const text = String(raw || "").trim();
    let m = /^(\d{1,2}):(\d{1,2}):(\d{1,2})[,.](\d+)$/.exec(text);
    if (!m) m = /^(\d{1,2}):(\d{1,2})[,.](\d+)$/.exec(text); // 无小时
    if (!m) return null;
    const frac = m.length === 5 ? Number(m[4]) / Math.pow(10, m[4].length) : Number(m[3]) / Math.pow(10, m[3].length);
    const parts = m.length === 5 ? [+m[1] * 3600 + +m[2] * 60 + +m[3]] : [+m[1] * 60 + +m[2]];
    return roundSec(parts[0] + frac);
  }

  // 同吃 SRT 与 VTT：VTT 有 WEBVTT 头、时间戳用点；SRT 用逗号。都归一到 [{from,to,text}]（秒，一位小数）。
  function parseSubtitles(text) {
    const src = String(text || "").replace(/\r\n?/g, "\n");
    const subs = [];
    // 时间轴行：`起 --> 止`（VTT 可能在止后面跟 settings，剥掉）
    const TIME_RE = /^\s*([\d:.,]+)\s*-->\s*([\d:.,]+)/;
    const blocks = src.split(/\n{2,}/);
    for (const block of blocks) {
      const lines = block.split("\n").filter((l) => l.trim() !== "");
      if (!lines.length) continue;
      let idx = 0;
      // 跳过 WEBVTT 头 / 编号行 / NOTE 块
      while (idx < lines.length && !TIME_RE.test(lines[idx])) {
        if (/^(WEBVTT|NOTE|STYLE|REGION)/i.test(lines[idx].trim()) || /^\d+$/.test(lines[idx].trim())) {
          idx += 1;
          continue;
        }
        break;
      }
      const head = idx < lines.length ? TIME_RE.exec(lines[idx]) : null;
      if (!head) continue;
      const from = parseTimestamp(head[1]);
      const to = parseTimestamp(head[2].split(/\s+/)[0]);
      if (from == null || to == null || to <= from) continue;
      const body = lines.slice(idx + 1).join(" ").replace(/<[^>]+>/g, "").trim();
      // from/to 是一位小数（成稿与切点都用它）；fromRaw/toRaw 留原始精度——
      // 「空隙 ≥1s 才算硬气口」必须按真实时间判，否则 22.04→22.0 + 23.0 会被四舍五入
      // 凑成 1.0s 空隙、在本不该落刀的地方落一刀。
      subs.push({
        from: roundSec(from), to: roundSec(to),
        fromRaw: Number(from), toRaw: Number(to),
        text: body,
      });
    }
    subs.sort((a, b) => a.from - b.from);
    return subs;
  }

  /* ===== T 与字幕的一致性校验（文档「对不上怎么处理」表） ===== */
  function checkConsistency(subs, T) {
    const notes = [];
    if (!Number.isFinite(T) || T <= 0) {
      return { ok: false, action: "ask", question: "先给音频总时长 T（播放器里这条音轨有多少秒，保留一位小数）。不用字幕最后一条冒充 T。" };
    }
    if (!subs.length) return { ok: true, hasSubs: false, notes };
    const last = subs[subs.length - 1];
    const lastEnd = last.toRaw ?? last.to;
    const firstStart = subs[0].fromRaw ?? subs[0].from;
    if (lastEnd > T + 1e-9) {
      return {
        ok: false,
        action: "ask",
        question: `字幕最后一条止于 ${fmtSec(last.to)} 秒，比音轨总时长 ${fmtSec(T)} 秒长——是切到 T 还是时长给错了？`,
      };
    }
    if (T - lastEnd < TAIL_EPS) notes.push(`末条止 ≈ T（差 ${fmtSec(T - lastEnd)} 秒），按无尾奏处理，切到 T。`);
    else notes.push(`末条止 ${fmtSec(last.to)} < T ${fmtSec(T)}，约 ${fmtSec(T - lastEnd)} 秒是尾奏（无词，不对嘴）。`);
    if (firstStart > FIRST_OFFSET) notes.push(`首条起 ${fmtSec(firstStart)} > 约 1 秒，0–${fmtSec(firstStart)} 是前奏（无词，不对嘴）。`);
    return { ok: true, hasSubs: true, notes };
  }

  /* ===== 成段：每个硬气口都落刀（文档实例即如此），再处理 >15 强切与 <3 并段 ===== */
  // 相邻候选切点连成一段；单段 >15 秒（句子太长、气口不够密）按 15 秒强切并记下来；
  // 之后 <3 秒的段并进气口更空的邻段。段与段天然无重叠无空洞（共用切点）。
  function buildSegments(cutDecis, T) {
    const tEnd = toDeci(T);
    const all = [0, ...cutDecis.filter((d) => d > 0 && d < tEnd), tEnd];
    const segs = [];
    const forced = [];
    for (let i = 0; i < all.length - 1; i += 1) {
      let a = all[i];
      const b = all[i + 1];
      // 气口太稀：这一段超过 15 秒，按 15 秒切（长句段内中切）
      while (b - a > toDeci(SEG_MAX)) {
        const cut = a + toDeci(SEG_MAX);
        segs.push([a, cut]);
        forced.push(cut);
        a = cut;
      }
      segs.push([a, b]);
    }
    return { segs, forced };
  }
  // 候选切点：0、T、首条起点（若算前奏）、每个硬气口处的句子止点。
  // 阈值判据一律用 *Raw（真实时间），落刀位置才 roundSec 成一位小数。
  function candidateCuts(subs, T) {
    const tD = toDeci(T);
    const out = new Set([0, tD]);
    if (!subs.length) return [...out].sort((a, b) => a - b);
    const first = subs[0];
    if ((first.fromRaw ?? first.from) >= FIRST_OFFSET) out.add(toDeci(first.from));
    for (let i = 0; i < subs.length; i += 1) {
      const cur = subs[i];
      const next = subs[i + 1];
      const curEnd = cur.toRaw ?? cur.to;
      const nextStart = next ? (next.fromRaw ?? next.from) : Infinity;
      // 硬气口（真实空隙 ≥1s）才落刀；连句（<1s）不当气口。末条止点恒为候选（接尾奏）。
      if (!next || nextStart - curEnd >= HARD_GAP - 1e-9) out.add(toDeci(roundSec(curEnd)));
    }
    return [...out].filter((d) => d > 0 && d < tD).sort((a, b) => a - b);
  }

  // <3 秒的段并进邻段：看哪边气口更空（空隙大的一侧优先并），两端则并唯一邻段。
  function mergeShort(segs) {
    const min = toDeci(SEG_MIN);
    let changed = true;
    let guard = 0;
    while (changed && guard < 200) {
      changed = false;
      guard += 1;
      for (let i = 0; i < segs.length; i += 1) {
        if (segs[i][1] - segs[i][0] >= min) continue;
        if (segs.length === 1) break;
        if (i === 0) segs[1][0] = segs[0][0];
        else if (i === segs.length - 1) segs[i - 1][1] = segs[i][1];
        else {
          const gapL = segs[i][0] - segs[i - 1][0] - (segs[i - 1][1] - segs[i - 1][0]);
          const gapR = segs[i + 1][1] - segs[i + 1][0];
          if (gapR >= gapL) { segs[i][1] = segs[i + 1][1]; segs.splice(i + 1, 1); }
          else { segs[i - 1][1] = segs[i][1]; segs.splice(i, 1); }
          changed = true;
          break;
        }
        segs.splice(i, 1);
        changed = true;
        break;
      }
    }
    return segs;
  }

  /* ===== 主入口 ===== */
  // planSegments({ subs, T, branch }) →
  //   { ok:true, cuts:[秒], segments:[{id,index,from,to,dur,kind,noLyrics,lines}], notes:[] }
  //   { ok:false, action:"ask", question }
  // branch: "mv" | "presenter" | "standup"（只影响命名与「中间怎么收」的提示，语义判不了就写进 notes）
  function planSegments({ subs = [], T, branch = "mv" } = {}) {
    const tDeci = toDeci(T);
    const check = checkConsistency(subs, T);
    if (!check.ok) return check;
    const notes = [...(check.notes || [])];
    const names = BRANCH_NAMES[branch] || BRANCH_NAMES.mv;

    let cutDecis;
    if (!check.hasSubs) {
      // 无 SRT → 约 15 秒均分，末段吃剩余（余数 <3 并进倒数第二段）
      cutDecis = [];
      for (let d = toDeci(SEG_MAX); d < tDeci; d += toDeci(SEG_MAX)) cutDecis.push(d);
      notes.push(branch === "transfer"
        ? "动作迁移：按秒均分（无音轨可依据）。每段挂一条该段的驱动视频。"
        : "无字幕，按秒切（约 15 秒一段，末段吃剩余）。气口不知道，别当知道。");
    } else {
      cutDecis = candidateCuts(subs, fromDeci(tDeci));
      notes.push(`按字幕气口切：${subs.length} 条，硬气口（空隙 ≥${fmtSec(HARD_GAP)} 秒）才落刀。`);
      notes.push(`本分支「中间怎么收」＝${names.packRule}——代码判不了语义，逐段自己过一眼。`);
    }

    const packed = buildSegments(cutDecis, fromDeci(tDeci));
    const merged = mergeShort(packed.segs);
    if (packed.forced.length) notes.push(`有句子超过 ${SEG_MAX} 秒没气口可落，段内强切在 ${packed.forced.map(fromDeci).map(fmtSec).join(" / ")} 秒。`);

    const segments = merged.map(([a, b], i) => {
      const hit = subs.filter((s) => toDeci(s.from) < b && toDeci(s.to) > a);
      // 无词段：贴 0 起＝前奏/片头，贴 T 止＝尾奏/片尾，中间＝纯器乐/空镜（都不对嘴）
      const kind = hit.length ? "body" : a === 0 ? "prelude" : b === tDeci ? "tail" : "silent";
      return {
        id: segId(i),
        index: i + 1,
        from: fromDeci(a),
        to: fromDeci(b),
        dur: fromDeci(b - a),
        kind,
        noLyrics: !hit.length,
        lines: hit.map((s) => s.text).filter(Boolean),
      };
    });

    const cuts = [0, ...segments.map((s) => s.to)];
    const sumD = segments.reduce((acc, s) => acc + toDeci(s.dur), 0);
    if (sumD !== tDeci) notes.push(`⚠ 段时长相加 ${fmtSec(fromDeci(sumD))} ≠ T ${fmtSec(T)}，切段有洞或重叠，别用这版地图。`);
    const over = segments.filter((s) => s.dur > SEG_MAX + 1e-9 || s.dur < SEG_MIN - 1e-9);
    if (over.length) notes.push(`⚠ ${over.length} 段越出 ${SEG_MIN}–${SEG_MAX} 秒：${over.map((s) => `${s.id} ${fmtSec(s.dur)}s`).join("、")}。`);

    return { ok: true, cuts, segments, notes, branch, preludeName: names.prelude, tailName: names.tail };
  }

  const BRANCH_NAMES = {
    mv: { prelude: "前奏", tail: "尾奏", packRule: "歌词气口，不要切在半句词上" },
    presenter: { prelude: "片头", tail: "片尾", packRule: "讲词意群，同一论点尽量装进一段，论点换了再切" },
    standup: { prelude: "片头", tail: "片尾", packRule: "句界 + 笑点，欢呼/笑声/气口可单独做反应镜，不要切在半句包袱上" },
    // 动作迁移：没有音轨可依据，切点只能自己定；一段一个连续动作（换了姿势/舞步就另起一段）
    transfer: { prelude: "开场", tail: "收尾", packRule: "一段一个连续动作，姿势或舞步换了就切，别把两个动作塞一段" },
  };

  // 段 ID 必须 H3-UNIT- 开头，parseH3 的 H3_UNIT_RE 才认（这是「复用 parseH3、不写新解析器」的前提）。
  // 三位零填充：H3-UNIT-001 不会是 H3-UNIT-010 的前缀，配合版本正则 ^<id>(-\d+)?\. 天然防吞并。
  function segId(i) {
    return "H3-UNIT-" + String(i + 1).padStart(3, "0");
  }

  // 无 SRT 均分（单独导出方便测）
  function uniformCuts(T) {
    const tDeci = toDeci(T);
    const segs = [];
    for (let d = 0; d < tDeci; d += toDeci(SEG_MAX)) segs.push([d, Math.min(d + toDeci(SEG_MAX), tDeci)]);
    const last = segs[segs.length - 1];
    if (segs.length > 1 && last[1] - last[0] < toDeci(SEG_MIN)) {
      const prev = segs[segs.length - 2];
      prev[1] = last[1];
      segs.pop();
    }
    return segs.map(([a, b]) => fromDeci(b - a));
  }

  /* ===== liangmv:v1 时间线串（给 ComfyUI 切音频节点粘贴） ===== */
  // 首行固定 liangmv:v1；每行 `起点-终点`，最多一位小数；第一行起点必 0；最后一行终点必 = T；
  // 本行终点 = 下行起点；每段时长 3–15。
  function serializeLiangmv(segmentsOrCuts, T) {
    const pairs = Array.isArray(segmentsOrCuts) && segmentsOrCuts.length && Array.isArray(segmentsOrCuts[0])
      ? segmentsOrCuts
      : segmentsOrCuts.map
        ? segmentsOrCuts.map((s) => [s.from, s.to])
        : [];
    const lines = pairs.map(([a, b]) => `${fmtSec(a)}-${fmtSec(b)}`);
    return [LIANGMV_HEAD, ...lines].join("\n");
  }

  // 反解析并逐条校验；errors 非空即不可用。与 serializeLiangmv 严格往返。
  function parseLiangmv(str) {
    const src = String(str || "").replace(/\r\n?/g, "\n").trim();
    const errors = [];
    if (!src) return { cuts: [], T: 0, pairs: [], errors: ["空的"] };
    const lines = src.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines[0] !== LIANGMV_HEAD) errors.push(`首行必须是 ${LIANGMV_HEAD}（现在是「${lines[0] || "空"}」）`);
    const pairs = [];
    for (const line of lines.slice(lines[0] === LIANGMV_HEAD ? 1 : 0)) {
      const m = /^([\d.]+)-([\d.]+)$/.exec(line);
      if (!m) { errors.push(`「${line}」不是 起点-终点`); continue; }
      if (/\.\d{2,}/.test(m[1]) || /\.\d{2,}/.test(m[2])) errors.push(`「${line}」超过一位小数`);
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (!Number.isFinite(a) || !Number.isFinite(b)) { errors.push(`「${line}」不是数字`); continue; }
      pairs.push([roundSec(a), roundSec(b)]);
    }
    if (!pairs.length) return { cuts: [], T: 0, pairs: [], errors: [...errors, "没有一段"] };
    if (toDeci(pairs[0][0]) !== 0) errors.push(`第一行起点必须是 0（现在 ${fmtSec(pairs[0][0])}）`);
    for (let i = 0; i < pairs.length; i += 1) {
      const [a, b] = pairs[i];
      if (toDeci(b) <= toDeci(a)) errors.push(`第 ${i + 1} 行终点没大于起点`);
      const dur = fromDeci(toDeci(b) - toDeci(a));
      if (dur < SEG_MIN - 1e-9 || dur > SEG_MAX + 1e-9) errors.push(`第 ${i + 1} 行时长 ${fmtSec(dur)} 秒不在 ${SEG_MIN}–${SEG_MAX}`);
      if (i && toDeci(pairs[i - 1][1]) !== toDeci(a)) errors.push(`第 ${i + 1} 行起点 ${fmtSec(a)} ≠ 上一行终点 ${fmtSec(pairs[i - 1][1])}（有空洞或重叠）`);
    }
    const T = pairs[pairs.length - 1][1];
    const cuts = [0, ...pairs.map((p) => p[1])];
    return { cuts, T, pairs, errors };
  }

  // 由 pairs 直接出段（用户手改切点 / 从 liangmv 回填时用），带上词与无词判定
  function segmentsFromPairs(pairs, subs = [], T) {
    return pairs.map(([a, b], i) => {
      const hit = subs.filter((s) => toDeci(s.from) < toDeci(b) && toDeci(s.to) > toDeci(a));
      const dur = fromDeci(toDeci(b) - toDeci(a));
      return {
        id: segId(i), index: i + 1, from: roundSec(a), to: roundSec(b), dur,
        kind: hit.length ? "body" : (i === 0 ? "prelude" : i === pairs.length - 1 ? "tail" : "silent"),
        noLyrics: !hit.length,
        lines: hit.map((s) => s.text).filter(Boolean),
      };
    });
  }

  /* ===== 段内相对时间线（提示词 Timeline 用本段相对时间，0 到本段时长） ===== */
  /* ===== 主音频截取区间 =====
     整轨太长（前奏杂音/尾部静音/只想做副歌）时，先框一个 [a, a+winLen] 再切段。
     段地图一律活在「截取后时间线」上（0 起），落盘/喂工作流/素材包同源，
     所以切片时只要把字幕整体左移 a 秒、并把越过窗口尾的裁掉就能对上——不另造一套坐标。
     返回新数组，不改入参（fromRaw/toRaw 一起移，硬气口判据不受影响）。 */
  function shiftSubs(subs, offset, winLen) {
    const o = roundSec(Math.max(0, Number(offset) || 0));
    const clip = Number.isFinite(winLen) && winLen > 0 ? roundSec(winLen) : null;
    let out = (subs || []).map((s) => ({
      ...s,
      from: roundSec(s.from - o), to: roundSec(s.to - o),
      fromRaw: Number(((s.fromRaw ?? s.from) - o).toFixed(3)),
      toRaw: Number(((s.toRaw ?? s.to) - o).toFixed(3)),
    }));
    if (clip != null) {
      out = out
        .map((s) => ({ ...s, from: roundSec(Math.max(0, s.from)), to: Math.min(s.to, clip) }))
        .filter((s) => s.from < clip - 1e-9 && s.to > s.from + 1e-9);
    } else {
      out = out.filter((s) => s.to > 0 && s.to > s.from);
    }
    return out;
  }

  function relativeTimeline(seg, subs) {
    const out = [0];
    for (const s of subs) {
      if (toDeci(s.from) >= toDeci(seg.from) && toDeci(s.from) < toDeci(seg.to)) out.push(fromDeci(toDeci(s.from) - toDeci(seg.from)));
      if (toDeci(s.to) > toDeci(seg.from) && toDeci(s.to) <= toDeci(seg.to)) out.push(fromDeci(toDeci(s.to) - toDeci(seg.from)));
    }
    out.push(seg.dur);
    return [...new Set(out.map(roundSec))].sort((a, b) => a - b);
  }

  /* ===== PCM → WAV（16-bit，抄 canvas/voice-api-patch.js:1175 wrapPcmToWav 的头部写法） =====
     放这里而不是 motion-audio.js：纯数学、能 node 断言字节，motion-audio.js 只留 AudioContext 胶水。 */
  function pcmToWav(channelsData, sampleRate, opts = {}) {
    const chs = (channelsData || []).filter((c) => c && c.length);
    if (!chs.length) throw new Error("没有音频数据可编码");
    const mono = opts.mono !== false; // 对口型节点多数要单声道，默认合一路
    const frames = Math.min(...chs.map((c) => c.length));
    const outCh = mono ? 1 : Math.min(chs.length, 2);
    const rate = Math.round(sampleRate || chs[0].sampleRate || 44100);
    const buf = new ArrayBuffer(44 + frames * outCh * 2);
    const dv = new DataView(buf);
    const ascii = (off, s) => { for (let i = 0; i < s.length; i += 1) dv.setUint8(off + i, s.charCodeAt(i)); };
    ascii(0, "RIFF"); dv.setUint32(4, 36 + frames * outCh * 2, true); ascii(8, "WAVE");
    ascii(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, outCh, true);
    dv.setUint32(24, rate, true); dv.setUint32(28, rate * outCh * 2, true);
    dv.setUint16(32, outCh * 2, true); dv.setUint16(34, 16, true);
    ascii(36, "data"); dv.setUint32(40, frames * outCh * 2, true);
    let off = 44;
    for (let i = 0; i < frames; i += 1) {
      for (let c = 0; c < outCh; c += 1) {
        // mono 时只取第一路；立体声保留两路交叠
        const v = Math.max(-1, Math.min(1, chs[c][i] || 0));
        dv.setInt16(off, v < 0 ? v * 0x8000 : v * 0x7fff, true);
        off += 2;
      }
    }
    return buf;
  }

  // 起-止（秒）→ 样本区间：四舍五入到整样本，段长与喂给工作流的秒数同源
  function sampleRange(durationSec, from, to, sampleRate) {
    const rate = Math.round(sampleRate || 44100);
    const start = Math.max(0, Math.min(Math.round(toDeci(from) * rate / 10), Math.round(durationSec * rate)));
    const end = Math.max(start, Math.min(Math.round(toDeci(to) * rate / 10), Math.round(durationSec * rate)));
    return { start, end, frames: end - start };
  }

  const api = {
    LIANGMV_HEAD, SEG_MIN, SEG_MAX, HARD_GAP, TAIL_EPS,
    toDeci, fromDeci, roundSec, fmtSec,
    parseTimestamp, parseSubtitles, checkConsistency, shiftSubs,
    planSegments, uniformCuts, segmentsFromPairs, relativeTimeline,
    serializeLiangmv, parseLiangmv, segId, BRANCH_NAMES,
    pcmToWav, sampleRange,
  };
  if (typeof window !== "undefined") window.__MS_MOTION_MAP__ = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
