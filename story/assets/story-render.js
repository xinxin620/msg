(() => {
  "use strict";

  // 剧本专用渲染器：按 liang-drama-prompts 的格式契约解析，不是通用 Markdown。
  // 通用渲染器认不出场景 ID 与六个生产标签，而那正是导演台要显示的信息。
  // 结构：# EPxxx 标题 / ## EPxxx-SCxxx 内·地点·时间 / 角色（提示）：台词 / [VO] 等标签。
  // 只做只读渲染，不猜剧情语义；解析不了的行原样当动作段落，绝不丢内容。

  const TAGS = ["VO", "OS", "SFX", "画面文字", "连续性", "转场"];
  // 内外 放最前，否则「内外」会被「内」抢先匹配。
  const SCENE_RE = /^##\s+(EP\d+-SC\d+)\s+(内外|内|外)?\s*·?\s*(.*)$/;
  const TITLE_RE = /^#\s+(EP\d+[^\n]*)$/;
  // 对白：行首「角色名（可选提示）：台词」。冒号前不含空白/标点/括号，括注整体可选
  // （(?:…)?），否则「师娘：台词」这种无提示对白会被漏判成动作。
  const DIALOGUE_RE = /^([^\s：:（）()\[\]#，。！？、；]{1,24}?)(?:（([^）]*)）)?[：:]\s*(.+)$/;
  // 带括注的对白：「角色（提示）：台词」——括注是说话者的强证据。
  const CUE_DIALOGUE_RE = /^([^\s：:（）()\[\]#，。！？、；]{1,24}?)（[^）]*）[：:]\s*\S/;
  // 名字里几乎不会出现的虚词/动词，兜底排除明显不是人名的冒号前片段。
  const NON_NAME_RE = /[的了是在和与就都把被让向对从到又也还很太更着过呢吧啊呀]/;

  function tagOf(line) {
    const match = /^\[([^\]]+)\]/.exec(line.trim());
    if (!match) return "";
    return TAGS.includes(match[1]) ? match[1] : "";
  }

  // 名册预扫：与 skills 索引脚本的 --speaker 消歧同源。带括注的行（角色（提示）：）
  // 与 [VO]/[OS] 标签行里的说话者，是几乎不会误判的强证据；先建名册，再决定
  // 「师娘：台词」这类裸冒号行算不算对白。纯动作里的冒号（她有个习惯：数台阶）
  // 既无括注也不在名册，落到动作分支。误判只影响该行按动作还是对白渲染，正文不丢。
  function buildSpeakerRoster(lines) {
    const roster = new Set();
    let inComment = false;
    lines.forEach((line) => {
      const trimmed = line.trim();
      if (inComment) {
        if (trimmed.includes("-->")) inComment = false;
        return;
      }
      if (trimmed.startsWith("<!--")) {
        if (!trimmed.includes("-->")) inComment = true;
        return;
      }
      if (trimmed.startsWith("#") || !trimmed) return;
      if (CUE_DIALOGUE_RE.test(trimmed)) {
        const name = trimmed.slice(0, trimmed.indexOf("（")).trim();
        if (name && !NON_NAME_RE.test(name)) roster.add(name);
      }
      const tag = tagOf(trimmed);
      if (tag === "VO" || tag === "OS") {
        const rest = trimmed.replace(/^\[[^\]]+\]\s*/, "");
        const match = /^([^\s：:（）()\[\]#，。！？、；]{1,24}?)（[^）]*）[：:]/.exec(rest)
          || /^([^\s：:（）()\[\]#，。！？、；]{1,24}?)[：:]/.exec(rest);
        if (match && match[1] && !NON_NAME_RE.test(match[1])) roster.add(match[1]);
      }
    });
    return roster;
  }

  function parseScreenplay(text) {
    const source = String(text || "").replace(/\r\n?/g, "\n");
    const lines = source.split("\n");
    const roster = buildSpeakerRoster(lines);
    const blocks = [];
    let title = "";
    let current = null;
    let buffer = [];
    let inComment = false;

    const flushAction = () => {
      if (!buffer.length) return;
      const paragraph = buffer.join(" ").trim();
      buffer = [];
      if (!paragraph) return;
      (current ? current.blocks : blocks).push({ type: "action", text: paragraph });
    };

    const ensureScene = (raw) => {
      if (!current) {
        current = { type: "scene", id: "", intExt: "", place: "", time: "", raw, blocks: [] };
        blocks.push(current);
      }
      return current;
    };

    lines.forEach((line) => {
      const trimmed = line.trim();

      // HTML 注释块（模板示意）吞掉，支持跨行；否则示意行会污染视图。
      if (inComment) {
        if (trimmed.includes("-->")) inComment = false;
        return;
      }
      if (trimmed.startsWith("<!--")) {
        if (!trimmed.includes("-->")) inComment = true;
        return;
      }

      const titleMatch = TITLE_RE.exec(trimmed);
      if (titleMatch && !trimmed.startsWith("##")) {
        flushAction();
        title = titleMatch[1].trim();
        current = null;
        return;
      }

      const sceneMatch = SCENE_RE.exec(trimmed);
      if (sceneMatch) {
        flushAction();
        current = {
          type: "scene",
          id: sceneMatch[1],
          intExt: sceneMatch[2] || "",
          rest: sceneMatch[3] || "",
          raw: trimmed,
          blocks: [],
        };
        // 解析「地点 · 时间/天气」
        const parts = (sceneMatch[3] || "").split("·").map((p) => p.trim()).filter(Boolean);
        current.place = parts[0] || "";
        current.time = parts.slice(1).join(" · ");
        blocks.push(current);
        return;
      }

      if (!trimmed) {
        flushAction();
        return;
      }

      const tag = tagOf(trimmed);
      if (tag) {
        flushAction();
        ensureScene(trimmed);
        (current ? current.blocks : blocks).push({
          type: "tag",
          tag,
          text: trimmed.replace(/^\[[^\]]+\]\s*/, ""),
        });
        return;
      }

      // 其它 ## / # 开头的非规范标题，当小标题段落
      if (trimmed.startsWith("#")) {
        flushAction();
        (current ? current.blocks : blocks).push({ type: "heading", text: trimmed.replace(/^#+\s*/, "") });
        return;
      }

      const dialogue = DIALOGUE_RE.exec(trimmed);
      if (dialogue && !/^\s*[-*]/.test(trimmed)) {
        const speaker = dialogue[1].trim();
        const hasCue = !!dialogue[2];
        // 有括注＝强证据直接算对白；裸冒号行只认名册里的说话者，
        // 或极短且不含虚词的名字（名册可能漏掉全程不带提示的角色）。
        const known = roster.has(speaker) || (!NON_NAME_RE.test(speaker) && speaker.length <= 3);
        if (hasCue || known) {
          flushAction();
          (current ? current.blocks : blocks).push({
            type: "dialogue",
            speaker,
            cue: (dialogue[2] || "").trim(),
            line: dialogue[3].trim(),
          });
          return;
        }
      }

      buffer.push(trimmed);
    });

    flushAction();
    return { title, blocks };
  }

  // 角色配色：按出场顺序取色，同一角色全篇同色。
  function speakerColors(parsed) {
    const order = [];
    const walk = (items) => {
      items.forEach((block) => {
        if (block.type === "dialogue" && !order.includes(block.speaker)) order.push(block.speaker);
        if (block.blocks) walk(block.blocks);
      });
    };
    walk(parsed.blocks);
    const map = new Map();
    order.forEach((name, index) => map.set(name, index % 6));
    return map;
  }

  function countStats(parsed) {
    let scenes = 0;
    let dialogueLines = 0;
    let voicedChars = 0;
    let voLines = 0;
    const strip = (s) => s.replace(/[，。！？、；：""''（）…—\s]/g, "");
    const walk = (items) => {
      items.forEach((block) => {
        if (block.type === "scene") scenes += 1;
        if (block.type === "dialogue") {
          dialogueLines += 1;
          voicedChars += strip(block.line).length;
        }
        // [VO] 也占发声时间，计入 voicedChars；与 skill 的「VO 占全部台词字数比例」口径一致。
        if (block.type === "tag" && block.tag === "VO") {
          voLines += 1;
          voicedChars += strip(block.text).length;
        }
        if (block.blocks) walk(block.blocks);
      });
    };
    walk(parsed.blocks);
    // 可发声字 ÷ 约 4.1 字/秒（skill 中文小样本参考值），仅粗估，权威时长仍走 skills 的 Python。
    const estSeconds = voicedChars ? Math.round(voicedChars / 4.1) : 0;
    return { scenes, dialogueLines, voicedChars, voLines, estSeconds };
  }

  /* ===== H3 分镜解析（story 侧轻量版，结构校验权威仍在 skills 的 validate_h3_storyboard.py） ===== */
  // 契约：## H3-UNIT-EPxxx-... · 标题；单元元数据 "- 时长：N 秒" / "- 模式：reference"；
  // ### SHOT-... · 标题；### H3 提示词 下英文 ```text 块 + ### 中文对照 下中文块。
  const H3_UNIT_RE = /^##\s+(H3-UNIT-[^\s·]+)(?:\s*·\s*(.*))?$/;
  const H3_SHOT_RE = /^###\s+(SHOT-[^\s·]+)(?:\s*·\s*(.*))?$/;
  const H3_META_RE = /^-\s*([一-龥A-Za-z]+)：\s*(.+)$/;

  function parseH3(text) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const units = [];
    let unit = null;
    let shot = null;
    let section = ""; // unit | shot | prompt | contrast
    let fence = null; // { lang, lines[] }

    const commitFence = () => {
      const content = fence.lines.join("\n").replace(/^\n+|\n+$/g, "");
      // 正文块永远属于单元（契约里它在所有 SHOT 之后）。模型漏写「### H3 提示词 / ### 中文对照」
      // 小节标题时 section 还停在 shot，挂到 shot 上会让 unit.prompt 恒空＝卡片显示「缺正文」。
      // 无标题时按出现顺序认块：单元第一个代码块＝英文正文，之后＝中文对照。
      if (unit) {
        const zh = fence.lang === "zh" || section === "contrast"
          || (section !== "prompt" && unit.prompt);
        if (zh) unit.contrast = unit.contrast || content;
        else unit.prompt = unit.prompt || content;
      }
      fence = null;
    };

    lines.forEach((line) => {
      const trimmed = line.trim();

      if (fence) {
        if (trimmed.startsWith("```")) { commitFence(); return; }
        // 截断围栏（模型输出被 token 上限切断、闭合 ``` 缺失）会吞掉后续结构标题：
        // 遇 ## H3-UNIT / ### SHOT / ### H3 提示词 / ### 中文对照 强制闭合，只丢半截块，不丢后续单元。
        if (H3_UNIT_RE.test(trimmed) || H3_SHOT_RE.test(trimmed)
            || /^###\s*H3\s*提示词/.test(trimmed) || /^###\s*中文对照/.test(trimmed)) {
          // 只有被下一个单元标题截断才算内容丢失（###小节间漏闭合=少一行```，内容完整不标）
          if (unit && H3_UNIT_RE.test(trimmed)) unit.truncated = true;
          commitFence();
        } else {
          fence.lines.push(line);
          return;
        }
      }

      if (trimmed.startsWith("```")) {
        fence = { lang: section === "contrast" ? "zh" : "en", lines: [] };
        return;
      }

      const unitMatch = H3_UNIT_RE.exec(trimmed);
      if (unitMatch) {
        unit = { id: unitMatch[1], title: unitMatch[2] || "", meta: {}, shots: [], prompt: "", contrast: "" };
        shot = null;
        section = "unit";
        units.push(unit);
        return;
      }
      if (!unit) return;

      const shotMatch = H3_SHOT_RE.exec(trimmed);
      if (shotMatch && !/^###\s*H3\s*提示词/.test(trimmed) && !/^###\s*中文对照/.test(trimmed)) {
        shot = { id: shotMatch[1], title: shotMatch[2] || "", meta: {} };
        unit.shots.push(shot);
        section = "shot";
        return;
      }
      if (/^###\s*H3\s*提示词/.test(trimmed)) { section = "prompt"; shot = null; return; }
      if (/^###\s*中文对照/.test(trimmed)) { section = "contrast"; shot = null; return; }

      const meta = H3_META_RE.exec(trimmed);
      if (meta && (section === "unit" || section === "shot")) {
        const target = section === "unit" ? unit : shot;
        if (!target.meta[meta[1]]) target.meta[meta[1]] = meta[2].trim();
      }
    });

    if (fence) {
      if (unit) unit.truncated = true; // 文件结尾仍在围栏内=截断
      commitFence();
    }

    const stats = {
      units: units.length,
      shots: units.reduce((sum, u) => sum + u.shots.length, 0),
      over: units.filter((u) => {
        const sec = parseInt(String(u.meta["时长"] || ""), 10);
        return Number.isFinite(sec) && (sec < 4 || sec > 15);
      }).length,
      missingPrompt: units.filter((u) => !u.prompt.trim()).length,
      truncated: units.filter((u) => u.truncated).map((u) => u.id),
    };
    return { units, stats };
  }

  /* ===== 视觉设定 / 资产生图提示词 条目解析（对齐 liang-visual-assets-prompts 文档骨架） ===== */
  // 视觉设定.md：骨架是 ## 人物与造型|生物|地点与视图|道具与状态 分组 + ### CHAR-/LOC-/PROP- 条目 + #### LOOK- 变体；
  // 但小模型常写成 ## 人物/造型/场景/道具、### LOOK- 顶格、SCENE- 代 LOC-——分组标题只当开关，
  // 条目一律按 ID 前缀归四类，标题写法不再决定能不能显示。
  const ASSET_GROUP_RE = /^##\s+(人物与造型|人物|造型|生物|地点与视图|地点|场景|道具与状态|道具)\s*$/;
  const ASSET_ITEM_RE = /^###\s+((?:CHAR|LOOK|CREA|LOC|SCENE|PROP)-[A-Z0-9-]+)\s*(?:·\s*(.*))?$/;
  const ASSET_LOOK_RE = /^####\s+(LOOK-[A-Z0-9-]+)\s*(?:·\s*(.*))?$/;
  const VISUAL_CATS = ["人物与造型", "生物", "地点与视图", "道具与状态"];
  const VISUAL_PREFIX_CAT = { CHAR: "人物与造型", LOOK: "人物与造型", CREA: "生物", LOC: "地点与视图", SCENE: "地点与视图", PROP: "道具与状态" };

  function parseVisualAssets(text) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const buckets = {};
    VISUAL_CATS.forEach((c) => { buckets[c] = []; });
    let inGroup = false;
    let item = null;
    lines.forEach((line) => {
      const trimmed = line.trim();
      if (ASSET_GROUP_RE.test(trimmed)) { inGroup = true; item = null; return; }
      if (/^##\s/.test(trimmed)) { inGroup = false; item = null; return; }
      if (!inGroup) return;
      const m = ASSET_ITEM_RE.exec(trimmed);
      if (m) {
        item = { id: m[1], name: (m[2] || "").trim(), looks: [], bodyLines: [] };
        buckets[VISUAL_PREFIX_CAT[m[1].split("-")[0]]].push(item);
        return;
      }
      const lk = ASSET_LOOK_RE.exec(trimmed);
      if (lk) {
        // #### LOOK 挂父条目＝变体（名字进徽章）；父条目正文里也留这行标题，展开能看到变体锚点。
        if (item) item.looks.push({ id: lk[1], name: (lk[2] || "").trim() });
        if (item) item.bodyLines.push(line);
        return;
      }
      if (item && trimmed) item.bodyLines.push(line);
    });
    const groups = VISUAL_CATS.map((category) => ({ category, items: buckets[category] }));
    return {
      groups,
      total: groups.reduce((sum, g) => sum + g.items.length, 0),
      lookTotal: groups.reduce((sum, g) => sum + g.items.reduce((s, i) => s + i.looks.length, 0), 0),
    };
  }

  // 生成「资产生图提示词」文本时过滤 视觉设定.md：切除被禁条目块 + 总表里同 ID 行，
  // 其余行（文件头/分组标题/排版/未禁条目）逐字保留——纯重建会丢 preamble 与总表，故按行切。
  // disabledSet 只含视觉 ID（CHAR-/LOOK-/SCENE-/LOC-/PROP-/CREA-）；IMG- 前缀由调用方挡在外面。
  // 块结束认 `^#{1,3}\s`（#/##/###），故 `#### LOOK` 变体不算结束——禁父 ### CHAR 会连带吞掉它下面的 #### LOOK。
  function filterVisualDisabled(text, disabledSet) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const isBlockEnd = (t) => /^#{1,3}\s/.test(t);
    const out = [];
    let removed = 0;
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      const m = ASSET_ITEM_RE.exec(t); // ### <ID> · 名
      if (m && disabledSet.has(m[1])) {
        let j = i + 1;
        while (j < lines.length && !isBlockEnd(lines[j].trim())) j++;
        removed += 1;
        i = j - 1;
        continue;
      }
      const row = /^\|\s*([A-Z0-9-]+)\s*\|/.exec(t); // 资产出项总表：ID 在首格
      if (row && disabledSet.has(row[1])) continue;
      out.push(lines[i]);
    }
    return { text: out.join("\n"), removed };
  }

  // 切除 资产生图提示词.md 里被禁的 `## IMG-…` 条目块（+ 含该 ID 的总表行），其余逐字保留。
  // 块结束认 `^#{1,2}\s`（# 分节标题 / ## 下一条 IMG），`### 可复制提示词` 在块内不算结束。
  // disabledSet 只含 IMG- 前缀 ID（视觉 ID 由调用方挡在外面，与本文件条目对不上）。
  function filterPromptDisabled(text, disabledSet) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const isBlockEnd = (t) => /^#{1,2}\s/.test(t);
    const up = new Set([...(disabledSet || [])].map((id) => String(id).toUpperCase()));
    const out = [];
    let removed = 0;
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      const m = PROMPT_ITEM_RE.exec(t); // ## IMG-<…> · 名
      if (m && up.has(m[1].toUpperCase())) {
        let j = i + 1;
        while (j < lines.length && !isBlockEnd(lines[j].trim())) j++;
        removed += 1;
        i = j - 1;
        continue;
      }
      const row = /^\|\s*(IMG-[A-Z0-9-]+)\s*\|/i.exec(t); // 总表首格＝IMG-ID
      if (row && up.has(row[1].toUpperCase())) continue;
      out.push(lines[i]);
    }
    return { text: out.join("\n"), removed };
  }

  // 把某视觉条目（### 或 #### 标题行）的正文区整段换成 newBody（普通 markdown 行，无 `> ` 前缀）。
  // 正文区＝标题行之后到下一个任意级别标题行（^#{1,4}\s）或 EOF；标题行本身不动（改名走 renameItemName）。
  // 找不到条目抛中文。调用方传「最新读到的 text」，避免旧行号错位。
  function replaceVisualBody(text, id, newBody) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const headRe = new RegExp("^#{3,4}\\s+" + id + "\\s*(?:·.*)?$");
    const at = lines.findIndex((l) => headRe.test(l.trim()));
    if (at < 0) throw new Error("没找到条目 " + id);
    let end = lines.length;
    for (let j = at + 1; j < lines.length; j++) {
      if (/^#{1,4}\s/.test(lines[j].trim())) { end = j; break; }
    }
    const body = String(newBody || "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.trimEnd()).join("\n").trim();
    const kept = body ? body.split("\n") : [];
    lines.splice(at + 1, end - at - 1, ...(kept.length ? ["", ...kept, ""] : []));
    return lines.join("\n");
  }

  // 资产生图提示词.md：## IMG-xxx · 名 条目；### 可复制提示词 下引用块行（> 开头）算有正文。
  const PROMPT_ITEM_RE = /^##\s+(IMG-[A-Z0-9-]+)\s*(?:·\s*(.*))?$/;
  const HAS_CJK_RE = /[㐀-鿿　-〿＀-￯]/;

  // 「中英结合」正文＝整段英文 + 空一行 + 整段中文对照。按空行切段，含汉字的段算中文。
  // 模型漏了那个空行时退一步：在「前面几行都不含汉字」的第一条含汉字行处切。
  // 首段就是中文（纯中文档）或整段每行都混着汉字（旧逐词括注）时不算双语，en 留空/单段。
  function splitBilingualBody(body) {
    const text = String(body || "").replace(/\r\n?/g, "\n").trim();
    if (!text) return { en: "", zh: "", bilingual: false };
    let blocks = text.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
    if (blocks.length === 1) {
      const lines = blocks[0].split("\n");
      const cut = lines.findIndex((l, i) => i > 0 && HAS_CJK_RE.test(l) && !lines.slice(0, i).some((s) => HAS_CJK_RE.test(s)));
      if (cut > 0) blocks = [lines.slice(0, cut).join("\n"), lines.slice(cut).join("\n")];
    }
    const zhIdx = blocks.findIndex((b) => HAS_CJK_RE.test(b));
    if (zhIdx < 0) return { en: blocks.join("\n\n"), zh: "", bilingual: false };
    return {
      en: blocks.slice(0, zhIdx).join("\n\n"),
      zh: blocks.slice(zhIdx).join("\n\n"),
      bilingual: zhIdx > 0,
    };
  }

  // 「剧本转分镜」附图：从 资产生图提示词.md + 手动资产.md 组采用图清单（资产ID | 中文名 | 类型 | 文件名）。
  // 03 出片按 IMG-ID 精确取图，清单让文本模型把 `<Subject N>` 映射行写成 `= IMG-…`，同一套 ID 通吃。
  const ASSET_ID_RE = /^IMG-(CHAR|LOOK|VAR|STATE|CREA|LOC|PROP|SCENE)-/i;
  const IMG_TYPE_LABEL = { CHAR: "人物", LOOK: "人物", VAR: "人物变体", STATE: "状态", CREA: "生物", LOC: "场景", SCENE: "场景", PROP: "道具" };
  function imgTypeOf(id) {
    const m = ASSET_ID_RE.exec(String(id || ""));
    return m ? (IMG_TYPE_LABEL[m[1].toUpperCase()] || "") : "";
  }
  // adopted = { [IMG-ID]: 文件名 }（由调用方用 latestAdopted 口径算好；缺项＝这个 ID 还没有采用图）
  function buildAdoptedManifest(assetItems, manualItems, adopted) {
    const rows = [];
    const seen = new Set();
    const push = (id, name, isManual) => {
      const key = String(id || "").toUpperCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      const file = (adopted || {})[key] || "";
      rows.push({ id: key, name: String(name || "").trim(), type: isManual ? "手动卡" : (imgTypeOf(key) || "资产"), file, hasImage: !!file });
    };
    (assetItems || []).forEach((a) => push(a.id, a.name, false));
    (manualItems || []).forEach((a) => push(a.id, a.name, true));
    return rows;
  }
  // 清单 → 喂文本模型的纯文本。attach=true 时按挂图顺序编号（第 N 张＝<Picture N>），
  // 并明写「以附带图为准、视觉设定只补图上看不到的」，从源头消掉「文字描述 ≠ 实际出图」的分裂。
  function formatAdoptedManifest(rows, attach) {
    const withImg = (rows || []).filter((r) => r.hasImage);
    if (!withImg.length) return "";
    const head = attach
      ? [
        "【已采用图清单】下列资产已出图，随本消息按「序号」顺序附带（第 1 行图就是 `<Picture 1>`）。",
        "写主体映射时必须用表里的 IMG-ID 精确绑定：`<Subject N>` = 中文名 = `IMG-…` = `<Picture N>`。",
        "**外观一律以附带图为准**：图上看得到的样子（脸/发/服装/场景陈设）严格按图写；视觉设定只补图上拍不到的（如画外设定、动作意图）。",
        "文字描述与附带图冲突时，以图为准，不要按视觉设定重写外观。",
      ]
      : ["【已采用图清单】下列资产本集已出图（文件名在 assets/）。主体映射行必须把 `<Subject N>` 绑定到这里的 IMG-ID："];
    return [
      head.join("\n"),
      "",
      "| 序号 | IMG-ID | 中文名 | 类型 | 文件 |",
      "| --- | --- | --- | --- | --- |",
      ...withImg.map((r, i) => `| ${attach ? i + 1 : "-"} | ${r.id} | ${r.name || "（未命名）"} | ${r.type} | ${r.file} |`),
    ].join("\n");
  }
  // 从 剧本.md 原文判定「这段素材以谁为主」：名/角色ID 命中数打分，用于选挂哪些采用图。
  // tokens = 该资产可用于命中的字符串集合（中文名、ID 段）；有命中视为「本集素材提到它」。
  function pickImgIds(text, rows) {
    const hay = String(text || "").toUpperCase();
    const raw = String(text || "");
    return (rows || [])
      .filter((r) => {
        if (!r.hasImage) return false;
        if (hay.includes(String(r.id).toUpperCase())) return true;
        // 名首段 = 去掉「角色四视图/基准板/造型变体四视图…」后缀（「陈诚公寓（客厅／玄关）」→「陈诚公寓」）。
        const head = String(r.name || "").split(/[\s（(]/)[0].trim();
        return !!(head && head.length >= 2 && raw.includes(head));
      })
      .map((r) => r.id);
  }

  // 从「主体映射」抽 Picture 槽 + 角色名 + IMG-ID，并按「参考图」行对齐。
  // 新协议：`<Subject 1>` = 陈诚 = `IMG-CHAR-CHENCHENG` = `<Picture 1>`；旧格式（无 IMG-ID）照旧吃名字。
  // 中间可夹一段 IMG-ID（新协议）；没夹时走旧形状。组 1＝角色名、组 2＝IMG-ID（可空）、组 3＝Picture 号。
  const PICTURE_MAP_RE = /`?\s*<\s*Subject\s*\d+\s*>\s*`?\s*[=＝]\s*`?([^=<>；;`]+?)`?\s*[=＝]\s*(?:`?(IMG-[A-Z0-9][A-Z0-9-]*)`?\s*[=＝]\s*)?`?<\s*Picture\s*(\d+)\s*>/gi;
  const REF_KEY_RE = /REF-([A-Za-z0-9][A-Za-z0-9_-]*|[一-龥]{1,6})/g; // ASCII 段不限长、中文段 1~6 字（防吃到下一条的汉字）
  function slotRefSeg(ref, start) {
    const rest = ref.slice(start + 4);
    const next = /REF-[A-Za-z0-9][A-Za-z0-9_-]*|IMG-[A-Z0-9][A-Z0-9-]*/i.exec(rest);
    return ref.slice(start, next ? start + 4 + next.index : ref.length);
  }
  function parsePictureSlots(unit) {
    const mapping = String((unit && unit.meta && unit.meta["主体映射"]) || "");
    const ref = String((unit && unit.meta && unit.meta["参考图"]) || "");
    const refByKey = [];
    const refImgByOrder = {};
    const rr = new RegExp(REF_KEY_RE.source, "g");
    let r;
    while ((r = rr.exec(ref))) {
      const key = (r[0] || "").replace(/-+$/, "").toUpperCase();
      const win = slotRefSeg(ref, r.index);
      const ord = /顺序[：:]\s*(\d+)/.exec(win);
      const cn = /《([^》]+)》/.exec(win);
      refByKey.push({ key, order: ord ? Number(ord[1]) : 0, name: cn ? cn[1].trim() : "" });
    }
    const ri = /IMG-[A-Z0-9][A-Z0-9-]*/gi;
    while ((r = ri.exec(ref))) {
      const win = slotRefSeg(ref, r.index);
      const ord = /顺序[：:]\s*(\d+)/.exec(win);
      if (ord && !refImgByOrder[Number(ord[1])]) refImgByOrder[Number(ord[1])] = r[0].toUpperCase();
      // 无顺序号的写法：按出现次序对齐 Picture 1..N（REF- 条目也计数，保持槽序一致）。
      if (!ord) {
        const nth = ref.slice(0, r.index).split(/REF-[A-Za-z0-9][A-Za-z0-9_-]*/i).length;
        if (!refImgByOrder[nth]) refImgByOrder[nth] = r[0].toUpperCase();
      }
    }
    const slots = [];
    const seen = new Set();
    const rm = new RegExp(PICTURE_MAP_RE.source, "gi");
    let m;
    while ((m = rm.exec(mapping))) {
      const picture = Number(m[3]);
      if (!picture || seen.has(picture)) continue;
      seen.add(picture);
      const byOrder = refByKey.find((x) => x.order === picture);
      const mapped = m[2] ? m[2].toUpperCase() : "";
      slots.push({
        picture,
        charName: m[1].trim(),
        imgId: mapped || (refImgByOrder[picture] || ""),
        refKey: byOrder ? byOrder.key : (refByKey[slots.length - 1] ? refByKey[slots.length - 1].key : ""),
      });
    }
    if (!slots.length) {
      refByKey.forEach((x, i) => {
        const picture = x.order || i + 1;
        if (seen.has(picture)) return;
        seen.add(picture);
        slots.push({ picture, charName: x.name, imgId: refImgByOrder[picture] || "", refKey: x.key });
      });
    }
    // 不挂图的 Subject 也要留占位槽（「= 纯文字定义 / 无参考图」）：序号对齐要完整，
    // 否则出片确认台少了这一格，用户看不到「这个主体没参考图」。只在映射行已产出槽时补。
    if (slots.length) {
      const PLACEHOLDER_RE = /`?\s*<\s*Subject\s*(\d+)\s*>\s*`?\s*[=＝]\s*`?([^=<>；;`]+?)`?\s*[=＝]\s*`?([^；;`]+?)`?\s*(?:[=＝]\s*(?:S\d+|`?[^；;`]+)?)?(?:；|;|$)/gi;
      let p;
      const have = new Set(slots.map((s) => s.picture));
      while ((p = PLACEHOLDER_RE.exec(mapping))) {
        if (!/纯文字定义|无参考图/.test(p[3])) continue;
        const idx = slots.length + 1;
        if (have.has(idx)) continue;
        have.add(idx);
        slots.push({ picture: idx, charName: p[2].trim(), imgId: "", refKey: "", placeholder: true });
      }
    }
    slots.sort((a, b) => a.picture - b.picture);
    return slots;
  }

  function parseAssetPrompts(text) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const items = [];
    let item = null;
    let inCopy = false;
    let section = ""; // 当前 `# X类` 一级标题（分节写回后可据此归类条目）
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      const m = PROMPT_ITEM_RE.exec(trimmed);
      if (m) {
        if (item) item.endLine = idx;
        // startLine/endLine：该条目在文件里的行区间 [start, end)，供「删除条目」按行切除。
        item = { id: m[1], name: (m[2] || "").trim(), copyLines: 0, body: "", startLine: idx, section };
        items.push(item);
        inCopy = false;
        return;
      }
      if (/^#\s/.test(trimmed) && !/^##/.test(trimmed)) {
        if (item) item.endLine = idx;
        item = null;
        inCopy = false;
        section = trimmed.replace(/^#\s+/, "").trim();
        return;
      }
      if (/^##\s/.test(trimmed)) { if (item) item.endLine = idx; item = null; inCopy = false; return; }
      if (!item) return;
      if (/^###\s*可复制提示词/.test(trimmed)) { inCopy = true; return; }
      if (/^###\s/.test(trimmed)) { inCopy = false; return; }
      if (inCopy && trimmed.startsWith(">")) {
        item.copyLines += 1;
        item.body = (item.body ? item.body + "\n" : "") + trimmed.replace(/^>\s?/, "");
      }
    });
    if (item) item.endLine = lines.length;
    items.forEach((it) => applyBilingual(it));
    return { items, missingCopy: items.filter((i) => !i.copyLines).length };
  }

  // 给条目补 bodyEn/bodyZh/bilingual：bodyEn＝喂生图模型的那段（中英结合时只取英文段），
  // bodyZh＝中文对照段。单语（纯英文/纯中文/旧的逐词括注混排）时 bodyEn＝整段正文、bodyZh 空，
  // 行为与改动前一致。
  function applyBilingual(item) {
    const parts = splitBilingualBody(item.body);
    item.bilingual = parts.bilingual;
    item.bodyEn = parts.bilingual ? parts.en : item.body;
    item.bodyZh = parts.bilingual ? parts.zh : "";
  }

  // 把某 IMG 条目 `### 可复制提示词` 下的引用正文整段换成 newBody（每行重新加 `> ` 前缀）。
  // 找不到该小节（缺正文）则在块尾补一个。按行操作、只动这一条的正文区，其余原样保留。
  // 返回替换后的全文；条目不存在抛中文。调用方应用「最新读到的 text」传入，避免旧行号错位。
  function replacePromptCopyBody(text, imgId, newBody) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const target = parseAssetPrompts(text).items.find((i) => i.id === imgId);
    if (!target) throw new Error("没找到条目 " + imgId);
    const bodyLines = String(newBody || "").replace(/\r\n?/g, "\n").split("\n")
      .map((l) => (l.length ? "> " + l : ">"));
    let headerIdx = -1;
    for (let i = target.startLine; i < target.endLine; i++) {
      if (/^###\s*可复制提示词/.test(lines[i].trim())) { headerIdx = i; break; }
    }
    if (headerIdx >= 0) {
      let regionEnd = target.endLine;
      for (let i = headerIdx + 1; i < target.endLine; i++) {
        const t = lines[i].trim();
        if (/^###\s/.test(t) || /^##\s/.test(t)) { regionEnd = i; break; }
      }
      // 正文区尾部的空行保留（不吞掉「下一条面前后留白」的排版）
      while (regionEnd > headerIdx + 1 && !lines[regionEnd - 1].trim()) regionEnd--;
      lines.splice(headerIdx + 1, regionEnd - (headerIdx + 1), ...bodyLines);
    } else {
      lines.splice(target.endLine, 0, "", "### 可复制提示词", ...bodyLines);
    }
    return lines.join("\n");
  }

  // 追加一条手动 IMG 条目（导演台「手动模式 · ＋ 新增条目」写盘用）：
  // 产出必须能被 parseAssetPrompts 原样读回——`# <heading>` 段（缺则文末新建）→
  // `## ID · 名` → `### 可复制提示词` → `> ` 引用正文行。已有同段则插到该段末尾。
  function appendPromptItem(text, entry) {
    const id = String(entry.id || "").trim();
    if (!id) throw new Error("条目 ID 不能为空");
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const heading = String(entry.heading || "").trim();
    const block = ["## " + id + (entry.name ? " · " + entry.name : "")];
    if (entry.body) {
      block.push("", "### 可复制提示词", "",
        ...String(entry.body).replace(/\r\n?/g, "\n").split("\n").map((l) => (l.length ? "> " + l : ">")));
    }
    // 定位 heading 段（顶格 `# X`）：段尾＝下一个顶格 # 行或文末；无段则文末新建。
    let secStart = -1;
    if (heading) {
      for (let i = lines.length - 1; i >= 0; i--) {
        if (/^#\s/.test(lines[i]) && lines[i].trim().replace(/^#\s+/, "").trim() === heading) { secStart = i; break; }
      }
    }
    const out = [];
    if (secStart < 0) {
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      if (lines.length) lines.push("");
      if (heading) out.push("# " + heading, "");
      out.push(...block, "");
      return lines.concat(out).join("\n");
    }
    let secEnd = lines.length;
    for (let j = secStart + 1; j < lines.length; j++) {
      if (/^#\s/.test(lines[j])) { secEnd = j; break; }
    }
    let insertAt = secEnd;
    while (insertAt > secStart + 1 && !lines[insertAt - 1].trim()) insertAt--;
    const tail = lines.slice(insertAt);
    while (tail.length && !tail[0].trim()) tail.shift(); // 段尾空行已被 block 自带的 "" 接管
    out.push(...lines.slice(0, insertAt), "", ...block, "", ...tail);
    return out.join("\n");
  }

  // 改条目的中文名（ID 不动，两份资产文件同用）：`##/###/#### ID · 名` 标题行只换 · 后段
  // （无 · 则补），「资产出项总表」同 ID 行的中文名格一并改。正文/引用块里的旧名措辞不碰
  // （改名以标题为准，正文是 AI 生成文）。找不到该 ID 抛中文；调用方传最新读到的全文。
  function renameItemName(text, id, newName) {
    const name = String(newName || "").replace(/\s+/g, " ").trim();
    if (!name) throw new Error("名字不能为空");
    if (/[#|]/.test(name)) throw new Error("名字不能含 # 或 |");
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const headRe = new RegExp("^(#{2,4}\\s+" + id + "\\s*)(?:·\\s*(.*))?$");
    const rowRe = new RegExp("^\\|\\s*" + id + "\\s*\\|");
    let hit = 0;
    lines.forEach((line, i) => {
      const t = line.trim();
      const m = headRe.exec(t);
      if (m) { lines[i] = m[1].trimEnd() + " · " + name; hit++; return; }
      if (rowRe.test(t)) {
        const cells = line.split("|");
        if (cells.length > 3) { cells[3] = " " + name + " "; lines[i] = cells.join("|"); hit++; }
      }
    });
    if (!hit) throw new Error("没找到条目 " + id);
    return lines.join("\n");
  }

  // 把某类型新生成的成稿合进文件：以 `# <heading>` 一级标题分段，删掉该类型旧段（可能多处），
  // 新段插回首段位置；原本没有该段 → 追加到末尾。其余行原样保留（段间恰好一个空行）。
  // content 防御性剥掉 `# ` 一级标题行（模型若自己写了分节标题，避免嵌套重复段）。
  function mergePromptSections(text, heading, content) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const isTop = (l) => /^#\s/.test(l.trim());
    const headingIs = (l, h) => isTop(l) && l.trim().replace(/^#\s+/, "").trim() === h;
    const bodyLines = String(content || "").replace(/\r\n?/g, "\n").split("\n")
      .filter((l) => !/^#\s/.test(l.trim()))
      .join("\n").trim().split("\n");
    const section = ["# " + heading, "", ...bodyLines];
    // 倒序切除所有同类型旧段；insertAt 最终停在首个切除位置（倒序 → 最后赋值最小下标）。
    let insertAt = -1;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!headingIs(lines[i], heading)) continue;
      let end = lines.length;
      for (let j = i + 1; j < lines.length; j++) { if (isTop(lines[j])) { end = j; break; } }
      lines.splice(i, end - i);
      insertAt = i;
    }
    if (insertAt >= 0) {
      const head = insertAt > 0 && lines[insertAt - 1].trim() ? [""] : [];
      lines.splice(insertAt, 0, ...head, ...section, "");
    } else {
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      if (lines.length) lines.push("");
      lines.push(...section);
    }
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    return lines.join("\n") + "\n";
  }

  // 按每单元「主体映射/参考图」里的 IMG-ID 现查音色绑定，注入/更新一行 `- 参考音色：IMG-…=文件名；…`。
  // binds＝{ "IMG-CHAR-XXX": {audioFile, voiceId} }（大写键）。命中才写、无命中删旧行（解绑自动清理）。
  // 值优先音频文件名，退 voice:<TTS音色ID>。插在「主体映射」行后（无则「参考图」行后，再无则单元末条元数据后）。
  function injectVoiceLines(text, binds) {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const norm = {};
    Object.keys(binds || {}).forEach((k) => { const b = binds[k]; if (b && (b.audioFile || b.voiceId)) norm[k.toUpperCase()] = b; });
    const unitStart = (t) => /^##\s+H3-UNIT-/.test(t);
    const mapLine = (t) => /^-\s*主体映射[：:]/.test(t);
    const refLine = (t) => /^-\s*参考图[：:]/.test(t);
    const voiceLine = (t) => /^-\s*参考音色[：:]/.test(t);
    const IMG_RE = /IMG-[A-Z0-9][A-Z0-9-]*/g;
    const starts = [];
    lines.forEach((ln, i) => { if (unitStart(ln.trim())) starts.push(i); });
    const out = [];
    const headEnd = starts.length ? starts[0] : lines.length;
    for (let i = 0; i < headEnd; i++) out.push(lines[i]);
    starts.forEach((s, k) => {
      const e = k + 1 < starts.length ? starts[k + 1] : lines.length;
      let anchor = -1, refAnchor = -1;
      const bound = [];
      const seen = new Set();
      for (let i = s; i < e; i++) {
        const t = lines[i].trim();
        if (anchor < 0 && mapLine(t)) anchor = i;
        if (refAnchor < 0 && refLine(t)) refAnchor = i;
        if (!mapLine(t) && !refLine(t)) continue;
        IMG_RE.lastIndex = 0;
        let m;
        while ((m = IMG_RE.exec(t))) {
          const id = m[0].toUpperCase();
          const b = norm[id];
          if (!b || seen.has(id)) continue;
          seen.add(id);
          bound.push(id + "=" + (b.audioFile ? b.audioFile : "voice:" + b.voiceId));
        }
      }
      if (anchor < 0) anchor = refAnchor;
      if (anchor < 0) {
        anchor = s;
        for (let i = s + 1; i < e; i++) {
          const t = lines[i].trim();
          if (/^#{2,3}\s/.test(t)) break;
          if (/^-\s/.test(t)) anchor = i;
        }
      }
      const newLine = bound.length ? "- 参考音色：" + bound.join("；") : null;
      for (let i = s; i < e; i++) {
        if (voiceLine(lines[i].trim())) continue;
        out.push(lines[i]);
        if (i === anchor && newLine) out.push(newLine);
      }
    });
    return out.join("\n");
  }

  // 只替换某单元「### H3 提示词 / ### 中文对照」小节内第一个 ``` 围栏的**内部正文**，
  // 小节标题行、围栏行、单元元数据行、其它单元一律不动（03 出片卡提示词弹窗重推理/手改的写回）。
  // prompt/contrast 传空＝该块不动；小节标题缺失且要替换时补「标题+围栏」整段；找不到单元抛中文。
  // 调用方须传最新读到的全文，写回后再用 parseH3 校验（同 replacePromptCopyBody 约定）。
  function replaceH3UnitBody(text, unitId, bodies) {
    const src = String(text || "").replace(/\r\n?/g, "\n");
    const esc = String(unitId || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const idx = src.search(new RegExp("^##\\s+" + esc + "\\b", "m"));
    if (idx < 0) throw new Error("没找到单元 " + unitId);
    const nextIdx = src.slice(idx + 1).search(/^##\s+H3-UNIT-/m);
    const blockEnd = nextIdx < 0 ? src.length : idx + 1 + nextIdx;
    const newPrompt = String(bodies && bodies.prompt != null ? bodies.prompt : "").trim();
    const newZh = String(bodies && bodies.contrast != null ? bodies.contrast : "").trim();
    if (!newPrompt && !newZh) return src;

    const lines = src.slice(idx, blockEnd).split("\n");
    // 认「### H3 提示词」或「### 中文对照」开头的小节标题（兼容带括号说明的写法）。
    const headRe = (zh) => new RegExp("^###\\s*" + (zh ? "中文对照" : "H3\\s*提示词"));
    const replaceSection = (zh, body) => {
      if (!body) return true;
      let h = -1;
      for (let i = 0; i < lines.length; i++) {
        if (headRe(zh).test(lines[i].trim())) { h = i; break; }
      }
      if (h < 0) return false; // 标题缺失：交给补写路径
      let open = -1;
      for (let i = h + 1; i < lines.length; i++) {
        const t = lines[i].trim();
        if (/^#{1,3}\s/.test(t)) break; // 小节还没开围栏就结束
        if (/^```/.test(t)) { open = i; break; }
      }
      if (open < 0) return false;
      let close = -1;
      for (let i = open + 1; i < lines.length; i++) {
        const t = lines[i].trim();
        if (/^```/.test(t)) { close = i; break; }
        if (/^##\s/.test(t)) break; // 截断围栏兜到下个单元标题为止
      }
      const inner = body.split("\n");
      if (close < 0) lines.splice(open + 1, lines.length - (open + 1), ...inner, "```");
      else lines.splice(open + 1, close - (open + 1), ...inner);
      return true;
    };
    const appended = [];
    if (!replaceSection(false, newPrompt)) appended.push("### H3 提示词", "", "```text", ...newPrompt.split("\n"), "```");
    if (!replaceSection(true, newZh)) appended.push("### 中文对照", "", "```text", ...newZh.split("\n"), "```");
    if (appended.length) {
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      lines.push("", ...appended);
    }
    return src.slice(0, idx) + lines.join("\n") + src.slice(blockEnd);
  }

  // 手工单元 → 标准 H3 块（03「手动出片」写盘用）：产出必须能被 parseH3 原样读回，
  // 故 meta 行排在 ### 小节之前（section 停在 unit 才认 `- 键：值`），围栏用 ```text。
  // 空字段整段省略（没正文的单元 parseH3 给 prompt=""，卡片显示「缺正文」）。
  function serializeH3Unit(unit) {
    const id = String(unit.id || "").trim();
    if (!id) throw new Error("单元 ID 不能为空");
    const title = String(unit.title || "").replace(/\s+/g, " ").trim();
    const mode = String(unit.mode || "reference").trim();
    const dur = String(unit.dur == null ? "" : unit.dur).trim();
    const prompt = String(unit.prompt || "").trim();
    const contrast = String(unit.contrast || "").trim();
    const lines = ["## " + id + (title ? " · " + title : ""), "- 模式：" + mode];
    if (dur) lines.push("- 时长：" + dur);
    if (prompt) lines.push("", "### H3 提示词", "", "```text", prompt, "```");
    if (contrast) lines.push("", "### 中文对照", "", "```text", contrast, "```");
    return lines.join("\n");
  }

  // 从全文切掉某单元整块（^## H3-UNIT-id 到下个 ^## H3-UNIT- 或文末），其余字节不动。
  // 块与块之间的空行算在本块尾部，删完由 head 的尾空行接上下一个块，不会出现空两行/粘连。
  function removeH3UnitBlock(text, unitId) {
    const src = String(text || "").replace(/\r\n?/g, "\n");
    const esc = String(unitId || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const idx = src.search(new RegExp("^##\\s+" + esc + "\\b", "m"));
    if (idx < 0) throw new Error("没找到单元 " + unitId);
    const nextIdx = src.slice(idx + 1).search(/^##\s+H3-UNIT-/m);
    const blockEnd = nextIdx < 0 ? src.length : idx + 1 + nextIdx;
    return (src.slice(0, idx) + src.slice(blockEnd)).replace(/\n+$/, "\n");
  }

  window.__MS_STORY_RENDER__ = { parseScreenplay, speakerColors, countStats, parseH3, parseVisualAssets, filterVisualDisabled, filterPromptDisabled, replaceVisualBody, parseAssetPrompts, replacePromptCopyBody, appendPromptItem, renameItemName, mergePromptSections, splitBilingualBody, buildAdoptedManifest, formatAdoptedManifest, pickImgIds, imgTypeOf, parsePictureSlots, injectVoiceLines, replaceH3UnitBody, serializeH3Unit, removeH3UnitBlock, TAGS };
})();
