(() => {
  "use strict";

  // 数据层（数字人视频 / motion 域）：作品扫描、sidecar 读写、段文件往返、
  // 段视频版本匹配、素材包文本组装。纯逻辑——fs/render/map 三个对象由调用方注入，
  // Node 里塞假对象即可测（见 _scratch/motion-data.test.js）。不碰 DOM、不读全局。
  //
  // 落盘布局（mroot: 根＝「容器即根」塌陷时作品直接落根下，否则带 数字人/ 层；
  // 旧 webdir: 卡恒 数字人/<作品>/，story 项目内与 剧集/ 平级，不占 EP 号）：
  //   数字人/<作品名>/作品.md   - 键：值 元数据（分支/总时长/音频/字幕/画幅/后端/工作流/时间线）
  //   数字人/<作品名>/段.md     标准 H3 单元块（parseH3 原样读回）+ 自有 meta 行「- 时间：起-止」「- 本段词：」
  //                            动作迁移另在文件头部带组行「> 组: gid || 组名 || （旧驱动槽，忽略） || 图池1 | 图池2」，段用「- 组：gid」归组
  //   数字人/<作品名>/采用.md   一行一条 `- SEG-001 | 文件:SEG-001-2.mp4`（人肉版本取舍）
  //   数字人/<作品名>/{audio,refs,videos,drive}/   drive/＝动作迁移分支的驱动视频（按段挂，一段一条；组＝标签＋图池，不持有驱动）
  // 段状态一律从文件系统派生（作品.md 有无时间行、段.md 有无正文/有无「- 驱动：」、videos/ 现扫、采用.md 钉没钉）。
  // 「生成中/失败/排队」自 20261212-2 起走共享任务登记层（tasks/assets/task-jobs.js，localStorage 台账）持久化，
  // 不再刷没；台账只做执行记录，段产物状态仍以文件系统为准，两边都不造假状态。

  const MOTION_DIR = "数字人"; // 约定层名＝旧 webdir:/root: 项目卡内的固定前缀，也是塌陷判定的比较值
  // 落盘层级（mroot: 新模型）：前缀层（数字人/ 或塌陷＝根本身）→ 项目夹 → 作品夹。
  // 判别纯磁盘态：夹内直接有 作品.md ＝作品（＝旧散作品，归入「未归类」），否则＝项目夹。
  // 建项目写 项目.md 占位保证空夹落盘；分类规则不依赖它（杂物夹视作空项目，页内可删）。
  // 旧 webdir: 卡＝单层平铺（无项目层），维持现状只读。
  // 作品相对路径前缀：mroot: 根跟「容器即根」快照走（塌陷＝空），旧卡恒带 数字人/。
  // 单一来源＝story-fs.motionPrefixFor；假 fs（node 测试无此方法）退回 MOTION_DIR 保持旧行为。
  async function prefixOf(fs, token) {
    return fs.motionPrefixFor ? await fs.motionPrefixFor(token) : MOTION_DIR;
  }
  // 路径拼装吃「段列表」：workRel(prefix, projRel, name, ...rest)——projRel 空串段自动过滤，
  // 兼容未归类/单层 webdir（projRel=""）与旧两层调用。
  const workRel = (...segs) => segs.filter((s) => s !== "" && s != null).join("/");
  const WORK_FILE = "作品.md";
  const SEG_FILE = "段.md";
  const ADOPT_FILE = "采用.md";
  const PROJECT_FILE = "项目.md"; // 空项目占位（保证新夹落盘；分类不依赖它，见头注释）
  const UNGROUPED = "未归类";      // 虚拟项目＝前缀层根下的散作品（旧两层模型遗留）
  const AUDIO_DIR = "audio";
  const REFS_DIR = "refs";
  const APIREFS_DIR = "apirefs";  // 出词附图：只给骨架出词的文本 API 看真图，与喂 ComfyUI 的 refs/ 分家
  const DRIVE_DIR = "drive";
  const VIDEOS_DIR = "videos";
  const VID_EXT_ALT = "mp4|webm|mov|m4v|mkv";
  const AUDIO_EXT_ALT = "mp3|wav|m4a|aac|ogg|oga|opus|flac";

  function escapeRegExp(s) {
    return String(s || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  /* ===== 作品元数据 sidecar（- 键：值，仿 story 角色音色.md 的容错） ===== */
  const WORK_KEYS = ["分支", "标题", "总时长", "音频", "字幕", "画幅", "后端", "工作流", "时间线",
    "歌曲名", "表演要求", "镜头策略", "场景参考", "截取起", "截取止"];

  function parseWorkMeta(text) {
    const meta = {};
    String(text || "").replace(/\r\n?/g, "\n").split("\n").forEach((line) => {
      if (!line.startsWith("- ")) return;
      const m = /^-\s*([一-龥A-Za-z]+)：\s*(.*)$/.exec(line);
      if (!m) return;
      if (meta[m[1]] === undefined) meta[m[1]] = m[2].trim();
    });
    return meta;
  }

  function serializeWorkMeta(meta) {
    const head = [
      "# 数字人作品",
      "",
      "> 由「数字人视频」工作区维护。一行一条 `- 键：值`，直接改本文件刷新即生效。",
      "> 分支：MV / 讲解 / 脱口秀 / 动作迁移。总时长＝播放器里这条音轨的秒数（一位小数，别用字幕末条冒充；动作迁移无音轨，总时长＝各段驱动视频时长相加）。",
      "> 时间线＝可粘贴给 ComfyUI 切音频节点的 liangmv:v1 串（围栏内原样，勿改格式）。",
      "",
    ];
    const lines = [];
    for (const k of WORK_KEYS) {
      const v = meta[k];
      if (v === undefined || v === null || String(v).trim() === "") continue;
      lines.push(`- ${k}：${String(v).replace(/\s+/g, " ").trim()}`);
    }
    return head.concat(lines).join("\n") + "\n";
  }

  /* ===== 段文件 = 标准 H3 单元块 + 自有 meta 行 =====
     meta 行必须排在 ### 小节之前才进 unit.meta（story-render serializeH3Unit 注释已写明）。
     「- 时间：0-11.5」＝本段起-止（一位小数）；「- 本段词：」＝该段歌词/讲词（可空）。 */

  /* ===== 动作迁移分组：一组＝标签＋图池；驱动随段（段块 `- 驱动：` 是唯一真源） =====
     段.md 头部组行（parseH3 前摘除，不污染单元块）：
       > 组: G1 || 组名 || （旧驱动槽，恒空/忽略） || img-1.png | img-13.png
     段块内 `- 组：G1` 归属；旧文件无组行 → migrateGroups 按连续同「- 驱动：」聚组（驱动只当聚组键）。 */
  const GROUP_LINE = /^>\s*组\s*[:：]\s*(.+)$/;
  const GROUP_SEP = " || ";

  function serializeGroupLine(g) {
    return `> 组: ${[g.id, g.name || g.id, g.drive || "", (g.pool || []).join(" | ")].join(GROUP_SEP)}`;
  }

  function parseGroupLines(text) {
    const groups = [];
    String(text || "").replace(/\r\n?/g, "\n").split("\n").forEach((line) => {
      const m = GROUP_LINE.exec(line);
      if (!m) return;
      const parts = m[1].split("||").map((s) => s.trim());
      if (!parts[0]) return;
      groups.push({
        id: parts[0], name: parts[1] || parts[0], drive: parts[2] || "",
        pool: (parts[3] || "").split("|").map((s) => s.trim()).filter(Boolean),
      });
    });
    return groups;
  }

  // 旧段.md（无组行）迁移：连续同驱动的段聚成一组（驱动只是聚组键，组不拥有驱动）；同名不连续拆两组。
  // 无驱动的段并入前一组；全空则建一个默认组。图池＝组内段 refs 并集（旧全局池收编）。
  function migrateGroups(segs) {
    const groups = [];
    let cur = null;
    for (const s of segs) {
      if (s.drive && (!cur || cur.drive !== s.drive)) {
        cur = { id: `G${groups.length + 1}`, name: `组${groups.length + 1}`, drive: s.drive, pool: [] };
        groups.push(cur);
      } else if (!cur) {
        cur = { id: `G${groups.length + 1}`, name: `组${groups.length + 1}`, drive: "", pool: [] };
        groups.push(cur);
      }
      s.gid = cur.id;
      for (const n of s.refs || []) if (!cur.pool.includes(n)) cur.pool.push(n);
    }
    return groups;
  }

  // 组只管池：段喂图记在段上（seg.refs ⊆ group.pool）；驱动随段，组不回灌。
  function hydrateSegsFromGroups(segs, groups) {
    if (!groups.length) return;
    const byId = Object.fromEntries(groups.map((g) => [g.id, g]));
    for (const s of segs) {
      const g = s.gid && byId[s.gid];
      if (!g) continue;
      s.refs = (s.refs || []).filter((n) => !g.pool.length || g.pool.includes(n));
    }
    // 组行有但段没挂上的池图，段卡挑图时自然可见，不用回填
  }

  // render.serializeH3Unit 产出的块里插两行自有 meta（在第一个 ### 之前）。
  function serializeSegBlock(seg, render) {
    const base = render.serializeH3Unit({
      id: seg.id, title: seg.title || "", mode: seg.mode || "reference",
      dur: seg.dur == null ? "" : `${seg.dur} 秒`, // 对齐 story「- 时长：N 秒」写法（一位小数）
      prompt: seg.prompt || "", contrast: seg.contrast || "",
    });
    const lines = base.split("\n");
    const inject = [];
    if (seg.from != null && seg.to != null) inject.push(`- 时间：${seg.from}-${seg.to}`);
    if (seg.words) inject.push(`- 本段词：${String(seg.words).replace(/\s+/g, " ").trim()}`);
    // 动作迁移：本段驱动视频（drive/ 下的文件名）。不落段.md 就刷新即丢，绝不靠内存态。
    // 文件名原样写：浏览器下载名常带空格，压成下划线会让重载后名字对不上盘上文件（旧版 bug）。
    if (seg.drive) inject.push(`- 驱动：${String(seg.drive).trim()}`);
    // 动作迁移：手改的出片秒数（null＝跟驱动长，不落盘）。驱动换了它不跟着变——这是用户显式覆写。
    if (seg.sec != null) inject.push(`- 出片秒数：${seg.sec}`);
    if (seg.gid) inject.push(`- 组：${String(seg.gid).trim()}`);
    // 段别名（右侧小框，≤10 字）：独立于「第 N 段」标题，落盘刷新不丢
    if (seg.alias) inject.push(`- 别名：${String(seg.alias).replace(/\s+/g, " ").trim().slice(0, 10)}`);
    // 本段参考图（refs/ 下文件名，'|' 分隔——safeName 已滤掉 '|'，Windows 也不允许）。设了＝该段只用这些。
    if (seg.refs && seg.refs.length) inject.push(`- 参考图：${seg.refs.join(" | ")}`);
    // 已挂但取消喂的（refsOff ⊆ refs）：单独一行，旧文件无此行＝全喂，天然兼容
    const offN = (seg.refsOff || []).filter((n) => seg.refs && seg.refs.includes(n));
    if (offN.length) inject.push(`- 参考图未选：${offN.join(" | ")}`);
    // 出词附图（骨架出词发文本 API 看真图用）：与「参考图」（喂 ComfyUI）分家，各挑各的
    if (seg.apiRefs && seg.apiRefs.length) inject.push(`- 出词附图：${seg.apiRefs.join(" | ")}`);
    // 附图用途说明（给文本 API 的一句话：图1=换脸参考…）：有图没说明＝模型只能猜图是干嘛的
    if (String(seg.apiNote || "").trim()) inject.push(`- 出词附图说明：${String(seg.apiNote).replace(/\s+/g, " ").trim()}`);
    // 骨架出词是否自动抽驱动视频 1 帧（动作迁移专用）：缺行＝抽（旧口径默认开）
    if (seg.driveFrame === false) inject.push(`- 驱动抽帧：否`);
    // 本段出词骨架覆写（空＝跟随顶栏全局；__none＝本段显式不用骨架）：缺行＝跟随，旧文件天然兼容
    if (seg.skeleton) inject.push(`- 出词骨架：${String(seg.skeleton).trim()}`);
    // 本段背景档覆写（空＝跟随顶栏全局）：缺行＝跟随，旧文件天然兼容
    if (seg.bgTier) inject.push(`- 背景档：${String(seg.bgTier).trim()}`);
    if (!inject.length) return base;
    const at = lines.findIndex((l) => /^###\s/.test(l));
    const cut = at < 0 ? lines.length : at;
    // 自有 meta 紧跟已有 meta 之后、第一个 ### 之前；若无 ### 就接在末尾
    return lines.slice(0, cut).concat(inject, lines.slice(cut)).join("\n");
  }

  // 整篇段.md：组行置顶（有 groups 才写＝动作迁移分支由视图传入），各块之间恰一空行。
  function serializeSegFile(segs, render, groups) {
    if (!segs.length && !(groups && groups.length)) return "";
    const head = (groups && groups.length) ? groups.map(serializeGroupLine).join("\n") + "\n\n" : "";
    return head + segs.map((s) => serializeSegBlock(s, render)).join("\n\n") + "\n";
  }

  // 用真 parseH3 读回，再把自有 meta 行拆成 seg 字段；组行先摘除。
  // 返回 groups：有组行用组行；旧文件无组行 → 按连续同驱动迁移聚组（不落盘，保存时固化）。
  function parseSegFile(text, render) {
    const raw = String(text || "").replace(/\r\n?/g, "\n");
    const groups = parseGroupLines(raw);
    const body = raw.split("\n").filter((l) => !GROUP_LINE.test(l)).join("\n");
    const { units, stats } = render.parseH3(body);
    const segs = units.map((u) => {
      const time = String(u.meta["时间"] || "").trim();
      const m = /^([\d.]+)-([\d.]+)$/.exec(time);
      const durRaw = String(u.meta["时长"] || "").trim();
      const durM = /([\d.]+)/.exec(durRaw);
      return {
        id: u.id,
        title: u.title || "",
        mode: u.meta["模式"] || "reference",
        from: m ? Number(m[1]) : null,
        to: m ? Number(m[2]) : null,
        dur: durM ? Number(durM[1]) : null,
        words: String(u.meta["本段词"] || "").trim(),
        drive: String(u.meta["驱动"] || "").trim(),
        sec: (() => { const n = Number(String(u.meta["出片秒数"] || "").trim()); return Number.isFinite(n) && n > 0 ? n : null; })(),
        gid: String(u.meta["组"] || "").trim(),
        alias: String(u.meta["别名"] || "").trim().slice(0, 10),
        refs: String(u.meta["参考图"] || "").split("|").map((s) => s.trim()).filter(Boolean),
        refsOff: String(u.meta["参考图未选"] || "").split("|").map((s) => s.trim()).filter(Boolean),
        apiRefs: String(u.meta["出词附图"] || "").split("|").map((s) => s.trim()).filter(Boolean),
        apiNote: String(u.meta["出词附图说明"] || "").trim(),
        driveFrame: String(u.meta["驱动抽帧"] || "").trim() === "否" ? false : true,
        skeleton: String(u.meta["出词骨架"] || "").trim(),
        bgTier: String(u.meta["背景档"] || "").trim(),
        prompt: u.prompt || "",
        contrast: u.contrast || "",
        truncated: !!u.truncated,
      };
    });
    const out = groups.length ? groups : (segs.some((s) => s.drive) ? migrateGroups(segs) : []);
    if (groups.length) hydrateSegsFromGroups(segs, groups);
    return { segs, stats, groups: out };
  }

  // 切掉某段整块（复用 render.removeH3UnitBlock 的边界口径），其余字节不动。
  function removeSegBlock(text, segId, render) {
    return render.removeH3UnitBlock(text, segId);
  }

  /* ===== 采用表（版本取舍）：- SEG-001 | 文件:SEG-001-2.mp4 ===== */
  function parseAdopted(text) {
    const out = {};
    String(text || "").replace(/\r\n?/g, "\n").split("\n").forEach((line) => {
      if (!line.startsWith("- ")) return;
      const parts = line.slice(2).split("|").map((s) => s.trim());
      const id = parts[0];
      if (!id || out[id]) return;
      const fileTok = parts.slice(1).map((t) => /^文件\s*[:：]\s*(.*)$/i.exec(t)).filter(Boolean)[0];
      const file = fileTok ? fileTok[1].trim() : "";
      if (file) out[id] = file;
    });
    return out;
  }

  function serializeAdopted(map) {
    const head = [
      "# 段成片采用",
      "",
      "> 一行一条 `- SEG-001 | 文件:SEG-001-2.mp4`：钉定该段采用哪个版本（videos/ 里的文件名）。",
      "> 没钉定的段＝有版本但待取舍；文件被删则回落「待取舍」。直接改本文件刷新即生效。",
      "",
    ];
    const lines = Object.keys(map).filter((k) => map[k]).map((k) => `- ${k} | 文件:${map[k]}`);
    return head.concat(lines).join("\n") + "\n";
  }

  /* ===== 版本匹配：mtime 优先 → -N 兜底 → 名字（逐字对齐 story latestAdoptedVideo） ===== */
  // 判据：文件名 ^<SEG-ID>(-\d+)?\.<ext>$，绝不从文件名反推 ID（防 SEG-001 吞 SEG-0010）。
  function segVidRe(segId) {
    return new RegExp("^" + escapeRegExp(segId) + "(-\\d+)?\\.(" + VID_EXT_ALT + ")$", "i");
  }

  // videos/ 一次列举 → 全部版本文件 [{name,lastModified}]（mtime 拿不齐按 0，排序回落 -N/名字）。
  // scanWork 用它 + segVersionsFrom 按段归组，替代旧「逐段 listDir」＝N 段 N 次同目录往返。
  async function listVideosAll(fs, token, dir) {
    let listing;
    try {
      listing = await fs.listDir(token, dir);
    } catch (e) {
      if (e && e.name === "NotFoundError") return [];
      throw e;
    }
    const files = listing.files.filter((f) => new RegExp("\\.(" + VID_EXT_ALT + ")$", "i").test(f.name));
    if (!files.length) return [];
    if (files.length === 1) return [{ name: files[0].name, lastModified: 0 }];
    const detail = await fs.listDirDetail(token, dir, files.map((f) => f.name));
    const keep = new Set(files.map((f) => f.name));
    return detail.files.filter((f) => keep.has(f.name)).map((f) => ({ name: f.name, lastModified: f.lastModified || 0 }));
  }

  // 从已列举文件里取某段版本（判据仍 segVidRe 正向匹配，绝不从文件名反推 ID——防 SEG-001 吞 SEG-0010）。
  function segVersionsFrom(all, segId) {
    return all
      .filter((f) => segVidRe(segId).test(f.name))
      .sort((a, b) => (a.lastModified || 0) - (b.lastModified || 0) || versionNum(a.name) - versionNum(b.name) || a.name.localeCompare(b.name));
  }

  // 返回该段全部版本，按 story 口径排序取「最新」。单段现扫兼容口；热路径（scanWork）走一次列举。
  async function listSegVideos(fs, token, workDir, segId) {
    return segVersionsFrom(await listVideosAll(fs, token, workRel(await prefixOf(fs, token), workDir, VIDEOS_DIR)), segId);
  }

  function versionNum(name) {
    const m = /-(\d+)\.[^.]+$/.exec(name);
    return m ? Number(m[1]) : 1;
  }

  // 「该段采用哪个文件」：采用.md 钉名且文件真存在 → 用它；否则回落现扫最新（mtime 优先）。
  // 吃已列举的视频清单（scanWork 热路径一次列举全段复用）；单段现扫走 adoptedVideo。
  function adoptedFrom(all, segId, adoptedMap) {
    const versions = segVersionsFrom(all, segId);
    if (!versions.length) return { file: "", versions: [] };
    const pinned = adoptedMap && adoptedMap[segId];
    const hit = pinned && versions.find((v) => v.name === pinned);
    return { file: hit ? hit.name : versions[versions.length - 1].name, versions, pinned: !!hit };
  }

  async function adoptedVideo(fs, token, workDir, segId, adoptedMap) {
    const all = await listVideosAll(fs, token, workRel(await prefixOf(fs, token), workDir, VIDEOS_DIR));
    return adoptedFrom(all, segId, adoptedMap);
  }

  // 补空位不递增（同 story nextVideoName）：SEG-001.mp4 被手删后重出落回 SEG-001.mp4，
  // 正因如此「哪个最新」必须 mtime 优先、不能只比 -N。
  async function nextSegVideoName(fs, token, workDir, segId, ext) {
    const dir = workRel(await prefixOf(fs, token), workDir, VIDEOS_DIR);
    let files = [];
    try { files = (await fs.listDir(token, dir)).files; } catch (e) { if (e && e.name === "NotFoundError") files = []; else throw e; }
    const e = (ext || "mp4").toLowerCase();
    const re = new RegExp("^" + escapeRegExp(segId) + "(?:-(\\d+))?\\.(" + VID_EXT_ALT + ")$", "i");
    const used = new Set();
    for (const f of files) {
      const m = re.exec(f.name);
      if (m) used.add(m[1] ? Number(m[1]) : 1);
    }
    let n = 1;
    while (used.has(n)) n += 1;
    return { dir, name: n === 1 ? `${segId}.${e}` : `${segId}-${n}.${e}` };
  }

  /* ===== 布局扫描（未授权先筛，绝不 listDir；NotFoundError 当空） =====
     前缀层直接子夹分类：夹内直接有 作品.md ＝散作品（归「未归类」），否则＝项目夹。
     项目夹的直接子夹＝作品（不再下探，UI 逐层建保证形状）。 */
  async function classifyDirs(fs, token, dirRel, skipNames) {
    const { dirs } = await fs.listDir(token, dirRel);
    const works = [];
    const projects = [];
    const skip = skipNames || new Set();
    for (const d of dirs) {
      if (!d.name || d.name.startsWith(".") || skip.has(d.name)) continue;
      let inner;
      try { inner = await fs.listDir(token, dirRel ? `${dirRel}/${d.name}` : d.name); }
      catch (_) { continue; } // 读不动的夹当杂物忽略
      if (inner.files.some((f) => f.name === WORK_FILE)) works.push(d.name);
      else projects.push(d.name);
    }
    return { works, projects };
  }
  const projWorks = (fs, token, dirRel) =>
    fs.listDir(token, dirRel).then(({ dirs }) =>
      dirs.map((d) => d.name).filter((n) => n && !n.startsWith(".")));

  // 项目视图一次拿全：根→项目（含各自作品名）＋根层散作品。塌陷态同名层夹＝旧残留跳过。
  async function scanLayout(fs, token, opts) {
    const timeoutMs = (opts && opts.timeoutMs) || 8000;
    let timer = null;
    const guard = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("扫描超时，点「刷新」重试")), timeoutMs); });
    try {
      const res = await Promise.race([
        (async () => {
          if (!(await fs.hasPermission(token))) return { noAuth: true, projects: [], loose: [], error: "" };
          const prefix = await prefixOf(fs, token);
          let top;
          try {
            top = await classifyDirs(fs, token, prefix || "", prefix === "" ? new Set([MOTION_DIR]) : null);
          } catch (e) {
            if (e && e.name === "NotFoundError") return { noAuth: false, projects: [], loose: [], error: "" };
            throw e;
          }
          const projects = [];
          for (const name of top.projects) {
            let works = [];
            try { works = await projWorks(fs, token, prefix ? `${prefix}/${name}` : name); } catch (_) { /* 空/读不动＝空项目 */ }
            projects.push({ name, works });
          }
          return { noAuth: false, projects, loose: top.works, error: "" };
        })(),
        guard,
      ]);
      return res;
    } catch (e) {
      return { noAuth: false, projects: [], loose: [], error: (e && e.message) || String(e) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // 某项目下的作品名列表。projRel=""＝未归类（前缀层根下的散作品夹）；
  // opts.flat＝旧 webdir 单层模型：前缀下所有文件夹都当作品（无项目层，旧行为逐字节不变）。
  async function listWorks(fs, token, projRel, opts) {
    const timeoutMs = (opts && opts.timeoutMs) || 8000;
    let timer = null;
    const guard = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("扫描超时，点「刷新」重试")), timeoutMs); });
    try {
      const res = await Promise.race([
        (async () => {
          if (!(await fs.hasPermission(token))) return { noAuth: true, works: [], error: "" };
          const prefix = await prefixOf(fs, token);
          const base = prefix || "";
          try {
            if (opts && opts.flat) {
              const names = await projWorks(fs, token, base);
              return { noAuth: false, works: base === "" ? names.filter((n) => n !== MOTION_DIR) : names, error: "" };
            }
            if (projRel) {
              let names = [];
              try { names = await projWorks(fs, token, `${base ? base + "/" : ""}${projRel}`); }
              catch (e) { if (!(e && e.name === "NotFoundError")) throw e; }
              return { noAuth: false, works: names, error: "" };
            }
            const { works } = await classifyDirs(fs, token, base, base === "" ? new Set([MOTION_DIR]) : null);
            return { noAuth: false, works, error: "" };
          } catch (e) {
            if (e && e.name === "NotFoundError") return { noAuth: false, works: [], error: "" };
            throw e;
          }
        })(),
        guard,
      ]);
      return res;
    } catch (e) {
      // 超时/IO 失败：交视图显示「扫描失败」，不抛未处理 rejection（同 tasks scanProject 口径）
      return { noAuth: false, works: [], error: (e && e.message) || String(e) };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // 建项目：写占位 项目.md（writeText 自动逐级建夹），同名夹已存在则复用不报错。
  async function ensureProject(fs, token, name) {
    const prefix = await prefixOf(fs, token);
    const rel = workRel(prefix, name, PROJECT_FILE);
    try { await fs.readText(token, rel); return { created: false }; } catch (_) { /* 新项目 */ }
    await fs.writeText(token, rel, `# 数字人项目 · ${name}\n\n> 占位文件，保证空项目也落盘。夹内「作品.md」直接子夹＝散作品，其余子夹＝项目。\n`);
    return { created: true };
  }

  // 散作品搬进项目：全量复制后删源（复制失败＝源原样，可重跑；同名覆盖）。
  async function copyTree(fs, token, fromRel, toRel) {
    const { dirs, files } = await fs.listDir(token, fromRel);
    for (const f of files) {
      const blob = await fs.readBlob(token, `${fromRel}/${f.name}`);
      await fs.writeBinary(token, `${toRel}/${f.name}`, blob);
    }
    for (const d of dirs) await copyTree(fs, token, `${fromRel}/${d.name}`, `${toRel}/${d.name}`);
  }
  async function moveWork(fs, token, workPath, destProj) {
    const prefix = await prefixOf(fs, token);
    const segs = String(workPath || "").split("/");
    const name = segs[segs.length - 1];
    if (!name) throw new Error("作品名为空");
    const src = workRel(prefix, workPath);
    const dst = workRel(prefix, destProj, name);
    if (src === dst) return { moved: false };
    await copyTree(fs, token, src, dst);
    await fs.removeTree(token, src);
    return { moved: true, to: dst };
  }

  // 单作品全量扫描 → { meta, segs, stats, adopted, videos:{segId:{file,versions}}, audioFiles }
  // 热路径：前缀+3 个 md+videos/audio/drive 一次并发取齐（videos 列一次全段复用），段多时不再逐段 listDir。
  // 超时守卫仅在交互路径显式传 opts.timeoutMs 才启用（开作品/列作品：IndexedDB 被别 frame 占锁时
  // open 不回调，无守卫＝点了没反应直到锁释放）；saveAll/出片收尾等「已落盘后回填」的后台调用
  // 默认不超时，绝不因守卫抛错中断正在完成的写盘收口。
  async function scanWork(fs, render, map, token, workDir, opts) {
    const timeoutMs = opts && opts.timeoutMs;
    if (!timeoutMs) return scanWorkInner(fs, render, map, token, workDir);
    let timer = null;
    const guard = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("读取作品目录超时，点「刷新」重试")), timeoutMs); });
    try {
      return await Promise.race([scanWorkInner(fs, render, map, token, workDir), guard]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function scanWorkInner(fs, render, map, token, workDir) {
    const base = workRel(await prefixOf(fs, token), workDir);
    const out = { work: workDir, meta: {}, segs: [], stats: null, adopted: {}, videos: {}, audioFiles: [], driveFiles: [], groups: [], error: "" };
    try {
      if (!(await fs.hasPermission(token))) { out.error = "未授权"; return out; }
    } catch (_) { out.error = "授权待确认"; return out; }

    const nullOn = (p) => p.catch(() => null); // 缺文件/读失败＝当没有（同旧逐个 try-catch）
    const [wr, sr, ar, vidsAll, au, dv] = await Promise.all([
      nullOn(fs.readText(token, `${base}/${WORK_FILE}`)),
      nullOn(fs.readText(token, `${base}/${SEG_FILE}`)),
      nullOn(fs.readText(token, `${base}/${ADOPT_FILE}`)),
      listVideosAll(fs, token, `${base}/${VIDEOS_DIR}`).catch(() => []), // videos/ 扫失败不拖垮整扫
      fs.listDir(token, `${base}/${AUDIO_DIR}`).catch((e) => { if (!(e && e.name === "NotFoundError")) throw e; return null; }),
      fs.listDir(token, `${base}/${DRIVE_DIR}`).catch((e) => { if (!(e && e.name === "NotFoundError")) throw e; return null; }),
    ]);

    out.meta = parseWorkMeta(wr ? wr.text : "");
    // 最近编辑时刻＝sidecar+成片 mtime 取最大（readText/listDirDetail 本已带回，零额外往返）。
    // FSA 读不到文件夹 mtime，作品卡排序靠它；单文件 videos 拿不到 mtime 时回落 sidecar。
    out.editTime = Math.max((wr && wr.lastModified) || 0, (sr && sr.lastModified) || 0, (ar && ar.lastModified) || 0,
      vidsAll.reduce((m, f) => Math.max(m, f.lastModified || 0), 0));
    const segText = (sr && sr.text) || "";
    if (segText.trim()) {
      const parsed = parseSegFile(segText, render);
      out.segs = parsed.segs; out.stats = parsed.stats; out.groups = parsed.groups || [];
    }
    out.adopted = parseAdopted((ar && ar.text) || "");

    for (const seg of out.segs) out.videos[seg.id] = adoptedFrom(vidsAll, seg.id, out.adopted);

    if (au) out.audioFiles = au.files.filter((f) => new RegExp("\\.(" + AUDIO_EXT_ALT + ")$", "i").test(f.name)).map((f) => f.name);

    // 动作迁移的驱动视频目录：现扫，视图据此判断组行/段块里写的驱动文件还在不在
    if (dv) {
      out.driveFiles = dv.files.filter((f) => new RegExp("\\.(" + VID_EXT_ALT + ")$", "i").test(f.name)).map((f) => f.name);
      // 旧版把段.md 里的驱动名空格压成下划线，盘上仍是原名 → 空格/下划线互认纠回，保存后即固化
      const norm = (s) => String(s).replace(/\s+/g, "_");
      const fix = (name) => (!name || out.driveFiles.includes(name) ? name : out.driveFiles.find((f) => norm(f) === norm(name)) || name);
      for (const seg of out.segs) seg.drive = fix(seg.drive) || ""; // 驱动随段：只纠段自己的，组不掺和
    }

    return out;
  }

  /* ===== 段状态派生（纯函数，可直接测） ===== */
  // 状态：待切 / 缺驱动 / 缺提示词 / 待出片 / 待取舍 / 已采用 /（生成中·失败＝内存瞬态，不在这）
  // needsDrive＝动作迁移分支：本段没挂驱动视频就没法出片，必须占一个状态，不能显示成「待出片」骗人。
  function deriveSegState(seg, scan, opts = {}) {
    const hasTime = seg.from != null && seg.to != null;
    if (!hasTime) return "待切";
    if (opts.needsDrive && !seg.drive) return "缺驱动";
    if (!String(seg.prompt || "").trim()) return "缺提示词";
    const v = (scan && scan.videos && scan.videos[seg.id]) || { file: "", versions: [] };
    if (!v.file) return "待出片";
    if (v.pinned) return "已采用";
    return "待取舍";
  }

  // 驱动视频落盘名：一段一条，重导覆盖同名（换 ext 时旧文件由视图删）。
  function driveFileName(segId, ext) {
    return `${segId}.${(ext || "mp4").toLowerCase()}`;
  }

  /* ===== 素材包文本组装（喂 liang-minimax-lipsync-prompt / 动作迁移出词的输入） ===== */
  // 纯字符串拼装：分支/T/完整切段表/本段起-止-时长/本段相对时间线/本段词/角色参考图/骨架全文。
  // node 里断言含必备字段即可，不碰网络不碰 DOM。
  function buildSegmentPack({ meta, seg, segments, subs, skeletonText, refImages, map, driveFile }) {
    const parts = [];
    const isTransfer = String(meta["分支"] || "") === "动作迁移";
    parts.push(isTransfer ? "【数字人动作迁移 · 本段素材包】" : "【数字人对口型 · 本段素材包】");
    parts.push(`分支：${meta["分支"] || "（未选）"}`);
    const T = meta["总时长"];
    if (isTransfer) {
      parts.push(`本片总时长：${T ? T + " 秒" : "（未填）"}`);
      parts.push(`驱动视频：${driveFile || seg.drive || "（本段还没挂驱动视频——出片前必须挂）"}`);
      parts.push("要求：只描述画面里该出现的角色/服装/场景/镜头，动作与时长以驱动视频为准，别在提示词里另编一套动作。");
    } else {
      parts.push(`音频总时长 T：${T ? T + " 秒" : "（未填，skill 要先问这个）"}`);
    }
    if (meta["画幅"]) parts.push(`画幅：${meta["画幅"]}`);
    if (meta["镜头策略"]) parts.push(`镜头策略：${meta["镜头策略"]}`);
    if (meta["歌曲名"]) parts.push(`歌曲名：${meta["歌曲名"]}`);
    if (meta["表演要求"]) parts.push(`内容与表演要求：${meta["表演要求"]}`);
    if (meta["场景参考"]) parts.push(`场景参考：${meta["场景参考"]}（存在 refs/；是否喂图以下方本段参考图列表为准）`);

    if (segments && segments.length) {
      parts.push("");
      parts.push("【全片切段表】");
      parts.push("| 段 | 起-止 | 时长 | 词/气口 |");
      for (const s of segments) {
        const word = s.noLyrics ? "（无词，不对嘴）" : (s.words || (s.lines && s.lines.join(" ")) || "");
        parts.push(`| ${s.id} | ${s.from}-${s.to} | ${s.dur}s | ${word} |`);
      }
    }

    const tl = !isTransfer && map && map.serializeLiangmv ? map.serializeLiangmv(segments || [], Number(T)) : "";
    if (tl) { parts.push(""); parts.push("【liangmv:v1 时间线串】（原样贴给 ComfyUI 切音频节点）"); parts.push("```"); parts.push(tl); parts.push("```"); }

    parts.push("");
    parts.push(`【本段】${seg.id}${seg.title ? " · " + seg.title : ""}`);
    parts.push(`起-止：${seg.from}-${seg.to}（时长 ${seg.dur} 秒）`);
    if (subs && seg.from != null && seg.to != null && map && map.relativeTimeline) {
      const rel = map.relativeTimeline(seg, subs);
      parts.push(`本段相对时间线（提示词 Timeline 用这个，0 到 ${seg.dur}）：${rel.join(" / ")}`);
    }
    if (!isTransfer) parts.push(`本段词：${seg.words || (seg.lines && seg.lines.join(" ")) || "（无）"}`);

    if (refImages && refImages.length) {
      parts.push("");
      parts.push("【角色参考图】（按 IMG-ID 对齐 <Subject N>，外观以图为准）");
      for (const r of refImages) parts.push(`- ${r.imgId || r.name || ""} ${r.path || ""}`.trim());
    }

    if (skeletonText) {
      parts.push("");
      parts.push("【骨架模板全文】");
      parts.push(skeletonText);
    }

    return parts.join("\n");
  }

  const api = {
    MOTION_DIR, WORK_FILE, SEG_FILE, ADOPT_FILE, AUDIO_DIR, REFS_DIR, APIREFS_DIR, VIDEOS_DIR, DRIVE_DIR,
    VID_EXT_ALT, AUDIO_EXT_ALT, WORK_KEYS,
    escapeRegExp, parseWorkMeta, serializeWorkMeta,
    serializeSegBlock, serializeSegFile, parseSegFile, removeSegBlock,
    serializeGroupLine, parseGroupLines, migrateGroups, hydrateSegsFromGroups,
    parseAdopted, serializeAdopted,
    segVidRe, versionNum, listSegVideos, adoptedVideo, nextSegVideoName,
    PROJECT_FILE, UNGROUPED, classifyDirs, projWorks, scanLayout, ensureProject, copyTree, moveWork,
    listWorks, scanWork, deriveSegState, buildSegmentPack, driveFileName,
  };
  if (typeof window !== "undefined") window.__MS_MOTION_DATA__ = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
