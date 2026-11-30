# 剧情导演台（story/）

> 域记忆。AGENTS.md 路由到这里；改动前先读本文件，再进 `story/assets/*.js` 头注释与代码。
> 零依赖静态页（IIFE 无构建），工作台 `story` 工作区的 frame 目标页（`?host=story` 嵌入，也可独立打开）。
> 定位：**项目/剧集管理 + 剧本专用查看**，不重实现写作——生成能力（小说→剧本、剧本→分镜、资产提取）归 `liang-drama-prompts` 等 skills 与后续「生成」批次，本域只读写文件、渲染、组织。

## 组成
- `story/index.html`：骨架（`#storyBody`/`#backBtn`/`#topTitle`/`#storyToast`/`#apiChip`）+ 图标 sprite + 版本守卫（`20261127-30`）。脚本顺序：`canvas/skill-templates-data.js` → `story-fs.js` → `story-render.js` → `story-gen.js` → `story.js`（defer）。**顺序不能乱**：story-gen.templates() 读 `__MS_SKILL_TEMPLATES_BUILTIN__`，story.js 的 boot 检查 FS/RENDER 且流水线要用 GEN。
- `story/assets/story-fs.js`：文件层。直连共享 IndexedDB `manshiguang-canvas-bridge`/`directoryHandles`（同 game.js 先例，**不加载 web-bridge.js**，避免画布 fetch/图片 src 补丁副作用）。挂 `window.__MS_STORY_FS__`。
- `story/assets/story-render.js`：专用解析器。挂 `window.__MS_STORY_RENDER__`：`parseScreenplay`/`speakerColors`/`countStats`/`parseH3`/`parseVisualAssets`/`parseAssetPrompts`。
- `story/assets/story.js`：外壳路由与视图（项目卡片 → 剧集树 + 三阶段 tab）。
- `story/assets/story.css`：主题。**与 studio 外壳同一套浅色 token**（`--bg:#eeecea` 等，抄自 `studio.css` :root）——外壳不是夜航星海深色，别按深色做。
- `story/assets/story-gen.js`：生成层（复用画布文本 API 配置 + skill 骨架，`generate`/`previewConfig`/`templates`/`templateById`），`20261123-4` 起随流水线挂页。

## 导演台布局（`20261123-5`，参考桶老师 H3 导演台重做）
项目内不再是「卡片列表点进项目」，而是**单页工作台**：
- **内容列通栏**（`20261127-30` 起）：`.wrap`/`.desk-bar`/`.ep-row`/`.phase-cards`/`.panel`/`.desk-intro` 原都 `max-width:1180px; margin:0 auto` 居中，宽屏左右各留大片空白。现去掉宽度封顶改**通栏自适应**，左右边距统一 `var(--desk-pad)`（`:root` 里 `32px`），`.desk-bar` 卡片宽 `calc(100% - var(--desk-pad)*2)`。项目网格列数（放大4/标准5/紧凑6）随窗口变宽自动铺满。
- **顶栏 `#apiChip`**：文本 API 配置/模型/缺项（`<button>`，点击直达设置：嵌入态 postMessage `open-settings` 让外壳切「设置」并定位文本 API 分区，独立标签页 `window.open` 设置页）。**徽标实时性**：story.js 监听 `storage` 事件（key=`manshiguang:canvas-text-api-profiles`）→ `refreshApiChip()`——设置页改配置/模型写 localStorage 会广播到其它 frame；story iframe 只隐藏不销毁，切回来不重跑 `renderDesk`，没这个监听徽标就一直显示跳转前的旧模型。
- **`.desk-bar`**：项目下拉（`projectSelect()`）+ 刷新 + 添加项目 + 删除项目。一个授权目录＝一部剧＝下拉一项。`20261126-1` 起整条做成卡片（边框/圆角/阴影），右侧用 `.db-spacer` 把操作按钮推到尾部。
- **下拉全部换成自绘 combo（`20261127-30`）**：原生 `<select>` 弹出层由系统绘制、CSS 管不到（Chrome 蓝条高亮那种），太丑。`comboSelect(items)` 返回贴近 select 的 API：`value` 读写、`setOptions(list)`、`hasOption(v)`、`onChange(fn)`、`disabled`、`title`。结构 `.combo > .combo-btn(.combo-label+.combo-chevron) + .combo-list(.combo-opt)`，**每个选项是独立描边小卡**（同工作台左栏 rail 项：圆角边框、hover 描边变紫、选中态紫边+浅底，靠卡片间 `gap` 区分，不用分隔线/勾选位）。**面板 `.combo-list` 用 `position:fixed`**（逃出 `.story-body{overflow:auto}` 裁剪，且随 control 被 `renderDesk` 的 `replaceChildren` 移除自动回收；`bottom`/`top` 按视口翻转，`.combo-list[hidden]{display:none}` 防 flex 覆盖 hidden）。全局 `pointerdown`(capture)/`resize`/`scroll` 关面板，`openCombo` 单例。替换点：`projectSelect`、`renderEpRow`、`epSelectWithNew`、genCard 的 输入/参考/输出/骨架 四个（`refSel` 改闭包变量，不再 `querySelector('[data-role="ref"]')`）。sprite 加 `s-icon-chevron`/`s-icon-check`。
- **未选项目时**：`renderEmptyState()` 渲染 `.desk-intro`（`.desk-intro-head` 左标题「选择一个项目继续」+ 提示、右侧 `.grid-size-bar` 尺寸切换）。项目卡 `.project-card.pc-rich` **是 `div[role=button]`**（卡里要放按钮，button 套 button 非法；Enter/空格键打开，`cursor:pointer`），**纵向三段**（参考工作流管理台卡）：`.pc-top`（`.pc-icon` 紫色渐变文件夹 + `.pc-name` + 右侧 `.pc-actions` 三个 `.pc-act` 图标按钮：**编辑=重命名 / 复制=复制项目卡 / 删除=移除项目卡**，删除按钮 hover 变红）→ `.pc-stats`（异步填充的 `.pc-badge`：`EP n` / `剧本 x/n` / `分镜 y/n`，下接 `.pc-bar` 剧本完成度进度条）→ `.pc-meta`（打开 / 修改 时间）。三个按钮一律 `stopPropagation`（点按钮不触发开项目）。
- **卡上三操作的 FS 层**：`FS.renameProject(token,name)` 同时改注册表条目与 `idb` token 记录的 `name`（缺一边下次读回旧名）；`FS.duplicateProject(token)` **只复制目录授权、不复制任何剧情文件**——新 token + 结构化克隆同一 `handle`，名字加「 副本」，两张卡指向同一物理目录、删一张不影响另一张（故意绕开 `addProject` 的 `isSameEntry` 判重）；`FS.removeProject(token)` 只删注册表与 token 记录。当前打开的项目被重命名/移除时同步 `state.projectName`/`state.token`。**统计走 `scanProjectStats()`**：先 `FS.hasPermission(token)`（只 queryPermission 不弹窗，未授权显示「授权待确认」），再 `FS.listDir(token,"剧集")` 拿 EP 目录名，**各集并行** `FS.listDirDetail(token,"剧集/EPxxx",EP_FILE_NAMES)`——第三参 `onlyNames` 只对名单内文件 `getFile()` 取时间戳（大目录逐文件 getFile 会明显拖慢），单集读失败 catch 掉只少计一集；结果存会话内 `projectStats` Map，`loadProjects()` 清空重算，渲染用 `fillProjectStats()` 异步回填（写前查 `card.isConnected`，整体套 `withTimeout` 8 秒——IndexedDB 偶发被其他 frame 占锁时 `open` 不回调，try/catch 拦不住挂起的 Promise，否则卡片永远停在「统计中…」；超时/异常都渲染成「统计失败/读取失败」徽标）。**回填时机坑**：`renderEmptyState()` 里卡片先攒进 `statJobs`，等 `body.appendChild(intro)` 之后才逐个 `fillProjectStats`——缓存命中时该函数全程无 `await`，若在建卡循环里调用，`card.isConnected` 仍是 `false` 会直接 return，表现为「刷新有统计、切档全卡『统计中…』」。**网格尺寸三档（参考图片工坊 `.size-btn`）：紧凑 6 列 / 标准 5 列 / 放大 4 列**，`grid-compact|standard|large` 类切换，各档卡片 padding/图标/字号也相应缩放；选档记 `localStorage["manshiguang:story:grid-size"]`（默认 standard），点档 `renderDesk()` 重渲但**保持当前阅读位置**（记 `body.scrollTop` 渲完恢复，同图片工坊 `renderGrid(false)` 不再跳顶）；按钮图标 `:before` 用 CSS 转义 `\25C6/\25A0/\25A3`（◆■▣，非 JS 的 `\uXXXX`）。**「添加项目」唯一入口 = `.desk-bar` 里「刷新」与「删除项目」之间的 `db-add` 按钮**。空项目时 `.pc-empty` 带文件夹图标。
- **卡片改名/复制后仍看得出指向哪个磁盘目录**：token 第三段就是授权时抓到的文件夹名（`webdir:<uuid>:<encodeURIComponent(文件夹名)>`），`dirNameOf(token)` 解出来。项目卡头部下加一行 `.pc-dir`「指向文件夹 xxx」（hover 给完整 title），顶栏项目下拉在显示名≠文件夹名时补成「显示名（指向 文件夹名）」，重命名/复制的 toast 也明说「不改磁盘目录名 / 与某目录指向同一文件夹」。**注意：rename/duplicate 只动卡片，浏览器无目录 rename、server 白名单也覆盖不到任意目录，绝不去改磁盘文件夹名。**
- **`.phase-cards`**：01 剧本创作 / 02 资产提炼与出图 / 03 分镜制作 三张大卡（`PHASES`），卡上显示「本集已就绪/等待产出」（`phaseReady()` 看本集该阶段视图文件是否存在）。
- **`.ep-row`**：本集下拉（`state.activeEp`，默认最新一集）+ 文件计数 + **「删除本集」按钮**（`db-del-ep`，有本集才显示）。删除=**真删磁盘目录** `剧集/EPxxx`（`FS.removeTree`：优先 `removeEntry(recursive:true)`，引擎抛 TypeError 才手动下钻删），confirm 文案明写「永久删除、无法恢复」；删完 `scanEpisodes()` 重扫并回落到最新一集，EP 号空出来下次导入仍从最大号往后排。与「移除项目卡」（只删注册表不动文件）是两回事。
- **`.panel`**：所选阶段面板 = 该阶段动作卡（`GEN_TASKS[phase]`）+ 查看区（`viewSection()` 用 `PHASE_VIEWS[phase]` 复用专用渲染器）。
- 深链 `?project=<token>` 命中注册项目直接载入。

**动作卡**：01 有「导入小说」卡（**双模式**：「选择文件」file input→FileReader 读 原文.md / 「粘贴文本」textarea 直接粘正文，两模式各自保留内容，写入与门禁共用同一 text；EP 自增新建 `nextEpName()`，>6 万字拒。**可开「按章拆分多集」（默认开启）**：`splitOn=true`，目标集下拉初始 disabled；`CHAPTER_RE` 识别独占一行的「第X章/回（中文或阿拉伯数字，可带 #/·/副标题）/Chapter N」，`splitChapters()` 切段（章后紧跟汉字不误判，如「第一章的回忆」；开头无标题散文 ≥50 字算一段）；**一章→1 集、多章→N 集，没识别到标题也不再拦截，整篇按 1 集写并给 `.split-note` 提示（要手动选集就关掉开关）**；预览每章→EP 行（起点 `nextEpName()` 自增，已有集不动），单章 >6 万字标红拦截，确认才逐集写盘——仍是「预览→确认」门禁。**拆分预览由「按章拆分预览」按钮点开（不再自动出现）**：主按钮 `save` 常驻，拆分模式下标「按章拆分预览」，点它才 `renderPreview()` 展开「识别出 N 章 → EPxxx」各行与「确认写入/取消」；**`splitHost` 在 `save` 之后 append（预览显示在按钮下方），`:empty` 时 margin 收掉不占位**；选完文件/粘贴/切 tab/切开关只调 `refreshPreview()`=`clearPreview()` 收起旧预览（内容变了不留过期行）。关掉开关才回到「写入 原文.md」手动指定目标集整篇写一集。+「小说转剧本」；02「资产提取（视觉设定）」「资产生图提示词」；03「剧本转分镜」。查看区 01=原文(raw)+剧本(screenplay)、02=视觉设定(visual)+生图提示词(prompts)、03=H3分镜(h3)。
**生成门禁不变**：`genCard()` 点「生成」只进预览 textarea，点「保存到本集」才 `writeText`（覆盖 confirm）；失败/`AbortController` 停止不写文件。API/骨架/回退链同下「生成」段。
**出图规格下拉（`20261130-4` 起；`20261130-5` 补平台）**：02「资产生图提示词」卡的确认项不再靠模型自己弹卡——`SPEC_GROUPS.image`（生图平台/比例与视图/画面风格/细节密度/背景色/提示词语言/覆盖范围）在卡片上直接渲染成一组自绘 combo（`.task-spec`），**选定即当确认卡已过**，`buildContext()` 把规格行以「【已确认的出图规格】」拼进 user，并明写「不要再输出确认卡」；默认值 `buildSpecPicker` 里 `def` 兜底，选档写 `localStorage["manshiguang:story:spec-image"]`（一次项目确认一次，之后沿用）。**这张卡的默认输入已改 `视觉设定.md`**（`inputFallback: "剧本.md"`：本集还没有视觉设定时自动退到剧本，note 明写「缺 视觉设定.md，按 剧本.md 生成」）——单发骨架里那句「按下面的视觉设定」原先喂的是剧本，模型只能凭剧本猜，两个人物之外的地点/道具就被漏掉了。`builtin-image-prompt` 模板同步重写（`BUILTIN_VERSION` 4→5）：去掉自弹确认卡指令，补「覆盖要求」逐条扫 `CHAR-/CREA-/LOC-/PROP-`、按【已确认的出图规格】的覆盖范围出条目、八段式与 `LOCK-` 锁面要求。`20261130-5` 补齐生图平台枚举 moss / h3生图：用户新版 `liang-skills/liang-visual-assets-prompts/SKILL.md` 已列这两个平台，下拉原先只抄了旧 skill 的五个 + Midjourney；**skill 改动以 `D:/data/workData/skills/liang-skills` 为准**（`~/.claude/skills/*` 是 2026-10-30 的旧副本）。 **下拉能滚动（`20261130-6`）**：`window` 捕获阶段的 `scroll` 监听原来无条件 `closeCombo()`，而**面板自身滚动也冒泡到 window**，滚轮一动就关，表现成「列不滚动、滚一下就没了」；现只在 `!openCombo.el.contains(e.target)`（页面或别的容器在滚）时关。另 `.combo-list` 写死 `max-height:320` 会在窗口底部出屏，`position()` 改成按展开方向的实际余量（`min(320, 上/下余量)`，下限 120px），并加 `overscroll-behavior:contain` 防滚到底带着整页滚。 **提示词语言默认改英文为主（`20261130-7`、`BUILTIN_VERSION` 5→6）**：用户定「英文为主，中文只是参考」。`SPEC_GROUPS.image` 语言组默认从 `mix` 改 `en`（选项重排：英文为主/中英结合中文为主/纯中文，原 `纯英文` 并入 `en` 的 brief「正文用英文书写，人物/地名可括注中文参考」）；同步 `liang-skills` 源（SKILL.md 缺省 49/确认表 106/工作流 173 + references/prompt-recipe.md 122）与嵌入模板 `builtin-visual-assets` 三处缺省，统一成「英文为主，中文仅作参考」——原 skill 内部 49/106 与 173 两处缺省打架（中英结合 vs 默认中文）一并消掉。 **视觉卡收回只出设定层（`20261130-8`、`BUILTIN_VERSION` 6→7）**：02 两张卡对应 2 个产出物，但「资产提取（视觉设定）」卡挂的是**整份 skill** 模板 `builtin-visual-assets`（名分上会同时吐 视觉设定.md + 图片提示词.md），单发适配头又写「直接产出完整成稿」，于是模型把可复制提示词正文也一起写进「视觉设定.md」（表现成「我只用视觉卡却也提取了生图提示词」）。修：`builtin-visual-assets` 模板内 5 处把出图指令收回——mission 改「本卡只出视觉设定层、不写可复制提示词正文/不出 IMG 条目」、Quick Start 改「拆完…写视觉设定条目」、`## 图片提示词要求` 段加「本卡不产出」、工作流第 10 步与「完成」清单的可复制正文项改「由 `builtin-image-prompt` 卡产出，本卡不写」；可复制提示词正文与 IMG 条目统一归「资产生图提示词」卡。两卡自此各管一份文件：视觉卡只出设定层，生图卡站在其上出图。

**输出上限与续写**（`20261127-30` 起）：生成卡新增「输出上限」数字框（`max_tokens`，默认 `GEN_MAX_TOKENS_DEFAULT=32000`，随请求发进 API）。此前请求体不带 `max_tokens`，网关按自身默认（常见 1~4K token）截断，推理模型的思考也算进这份预算，整集剧本被拦腰截停且页面不报错。现 `generate()` 返回 `finishReason`，`==="length"` 时 note 明写「已达上限被截断」并提示；「续写」按钮（`runGen("resume")`）以预览现有正文为前文再发一次请求、只追加续写部分（user 里带「勿重复、从最后一句之后接着写」）。`buildContext()` 抽出输入/参考/骨架/上限，fresh 与 resume 复用同一上下文。

> 旧 M1~M3 的「项目卡片网格 / 剧集树 / 三阶段子标签 / 制作流水线+剧集浏览双 tab」已被这版单页工作台取代；`story-render.js`/`story-fs.js`/`story-gen.js` 三个能力层不变，只重写了 `story.js` 视图层与 `story.css`。

## 三阶段 tab（`20261123-3`，已并入上面 phase-cards）
项目内按制作阶段分三个 tab（`STAGES` 注册表，files 顺序即子标签顺序）：
1. **原文与剧本**：`原文.md`（小说/大纲原文，raw 预览）+ `剧本.md`（专用渲染）。`原文.md` 是本域新增约定（skills 没有这个契约），生成批次「小说转剧本」从这里取输入。
2. **分镜工作台**：`H3分镜.md` → `parseH3` 单元卡（时长徽标 **4–15 秒越界标红**、模式、SHOT 表、英文正文块/中文对照块分块 + 一键复制）。
3. **资产列表**：`视觉设定.md` → `parseVisualAssets` 按四类分组（空组也显示）；`资产生图提示词.md` → `parseAssetPrompts` IMG 项 + 缺可复制正文计数。**生图提示词卡可展开**（`20261130-10`）：`parseAssetPrompts` 把每条 `### 可复制提示词` 下的 `>` 引用行剥成 `item.body`，`renderPrompts` 每张有正文的卡头部点一下展开 `copyBlock`（复用 H3 视图那套复制块，「复制」按钮整段粘走、缺正文的显示提示、`is-expanded` 控显隐 + caret 旋转，缺正文卡不可点）。**资产确认台**（`20261130-11`）：02 查看区加第三个 tab「资产确认台」（`PHASE_VIEWS.assets` 的 `render:"confirm"` 非文件 tab，`viewSection`/`loadView` 对 `render==="confirm"` 放行、不走「缺文件」拦截，直接读本集 `资产生图提示词.md` 当数据源）。`renderConfirm` 把每条 IMG 渲成一张 `.confirm-card`（16:9 占位/缩略 + ID/名 + 状态徽标 待出图/生成中/已采用/失败 + 操作「生成/上传并采用/编辑」）。**出图复用画布图片 API**：`story/assets/story-img.js`（`__MS_STORY_IMG__`，平行 story-gen）读 `manshiguang:canvas-api-profiles`+`canvas-api-settings`（builtin 云雾卡的 Key/BaseUrlOverride 在后者 `vendorConfigs.yunwu`），复刻 `model-patch` 的 grsai「提交 `/v1/api/generate`→轮询 `/v1/api/result?id=`」（base 含 `grsai`）与云雾原生（banana→`:generateContent`、gpt→`/v1/images/generations`），直连被 CORS 拦时回退 `/__textapi/proxy?url=`（同 story-gen `requestUpstream`）。**落盘**：结果 Blob 经 `story-fs` 新增 `writeBinary`（`writeText` 克隆，`createWritable` 本就吃任意 Blob）写进 `剧集/<EP>/assets/<IMG-ID>.png`；同 ID 重生成**不覆盖**，`nextAssetName` 取下一空位（`<id>-2.png`…，保留历史）；回显走 `story-fs` 新增 `readBlob`→`URL.createObjectURL`（项目目录不在 `ALLOWED_FOLDERS`，`/__media/` 读不到）。批量栏「生成全部缺图」/「生成角色四宫格」（只跑人物类）共享一个 `AbortController`，顶部「停止」中止批量 + 各在生成中的单卡（`card._genAbort`）。「编辑」切到「生图提示词」tab 并展开对应 `prompt-item`。出图规格沿用 `specSaved.image` 的 `view`（多视图 16:9 / single 9:16）。`node --check` 全过；真实浏览器出图/存盘/回显待用户 4173 实测。
剧集树状态点随之改为按阶段 3 个（script=紫 / storyboard=粉 / assets=绿）。

## 实体与键位
- 项目注册表：同 store 键 `story:projects` = `[{token,name,createdAt,lastOpened}]`。一个授权目录＝一部剧（方案①，用户 2026-11-23 拍板）。
- 项目 handle 记录：键 `webdir:<uuid>:<encoded-name>`，**只写 token 记录、绝不覆盖 `bridge:default`**——否则换项目会把画布资产目录一起改掉。
- 移除项目＝删注册表行 + 删 token 记录，不碰本地文件、不碰画布授权。
- 剧集目录约定：`<root>/剧集/EPxxx/{原文.md,剧本.md,视觉设定.md,资产生图提示词.md,H3分镜.md}`，文件名精确匹配（大小写敏感），缺失显示「缺」不放假数据。

## 消息契约
- story iframe → 外壳：`{source:"manshiguang-story-embed",type:"request-directory",requestId}`（iframe 内点「添加项目」时，`showDirectoryPicker` 必须顶层窗口，同资产授权先例）。
- story iframe → 外壳：`{source:"manshiguang-story-embed",type:"open-settings"}`（点顶栏 `#apiChip` 文本 API 徽标）。外壳 `focusSettingsSection("text-api")` 切到「设置」工作区，再向设置 frame 转发 `{source:"manshiguang-studio",type:"focus-section",section:"text-api"}`；设置页 `settings-page-patch` 收到后 `selectTopTab("api")` + 轮询调 `__MS_TEXT_API_PATCH__.open()` 定位文本 API tab。story 独立标签页（非嵌入）时不走 postMessage，直接 `window.open("../canvas/settings.html")`。
- 外壳 → story：`{source:"manshiguang-story-host",type:"directory-result",requestId,ok,token,name|error}`；取消回 `ok:false,cancelled:true`，story 侧静默返回。外壳处理器在 `studio/assets/studio.js` `handleStoryDirectoryRequest()`。
- story 独立标签页打开时不走 postMessage，直接顶层 `showDirectoryPicker`（`FS.isEmbedded()` 判别）。

## 剧本渲染器口径（story-render.js）
- 格式契约跟 `liang-drama-prompts`：`# EPxxx 集名`、`## EPxxx-SCxxx 内/外/内外 · 地点 · 时间`（**内外 必须排 alternation 最前**）、`角色（提示）：台词`、六个生产标签 `[VO][OS][SFX][画面文字][连续性][转场]`。
- **注释块必须整段吞掉（含跨行）**：模板示意注释（`<!-- ... -->`）不吞会污染视图；`inComment` 状态机，解析与名册预扫两处各一份，改动要同改。
- **对白消歧＝两遍名册法**（对齐 skills 索引脚本的 `--speaker` 名册思路）：预扫收集「带括注对白行 + VO/OS 行」的说话者名册；裸 `X：` 行只有 X 在名册、或（≤3 字且不含虚词 NON_NAME_RE）才判对白，否则算动作。「她有个习惯：数台阶」这类含冒号动作靠这条不跑偏。**纯正则永远无法完全消歧，别退回单遍判定**。
- 时长是粗估（可发声字÷4.1，VO 计入），页面明写「权威估算以 skills 的 duration_estimate 为准」——导演台不做门禁。
- 未知结构降级为动作段落原样显示，正文一字不丢。

## 分镜/资产解析口径（`20261123-3`）
- `parseH3` 跟 `liang-h3-storyboard-prompts` 骨架：`## H3-UNIT-… · 标题` / `- 时长：N 秒` / `### SHOT-…` / `### H3 提示词` 下英文 ```text 块 / `### 中文对照` 下中文块。**双块按 section 归属，不混**（英文块混中文=提示词污染，是 skill 点名的事故源）。解析不出单元时整篇 raw 兜底显示，不白屏。
- `parseVisualAssets`/`parseAssetPrompts` 跟 `liang-visual-assets-prompts` 的 `references/documents-and-extraction.md` 骨架：四分组标题精确匹配、`CHAR-/LOC-/PROP-/LOOK-/IMG-` ID 前缀；分组外内容（项目视觉方向/跨场连续性）只显示不解析。
- 浏览器侧解析只做**即时反馈**（越界/缺块计数），结构校验权威仍在 skills 的 `validate_h3_storyboard.py`——两边规则冲突时以 skills 为准并回改这里。

## 已知边界与坑
- **原生错误必须过 `friendlyError`**：File System Access 抛的是英文 `NotFoundError` 等，直接 `error.message` 上界面就是「A requested file or directory could not be found…」（用户 4173 实测截图抓到过）。fs 层读写入口统一 catch 翻中文；story.js 展示层拿到的应当已是中文。**翻中文时 `friendlyError` 保留原生 `name`**（`withName`），调用层才能区分「不存在」与真错误——典型：`scanProjectStats` 里新授权空目录没有 `剧集/`，`NotFoundError` 视为 0 集（显示「暂无剧集」），不算「读取失败」。
- `fileMeta` 的 `lastModified` 是浏览器缓存的元数据，可能滞后于磁盘；显示文案别写成「实时」。
- 逐集探测文件存在性 = 每集一次 `listDir`，几十集会有一串 IO；剧集数上千要改成懒探测（现状漫剧规模不需要）。
- 授权 token 与画布资产目录 token 同 store 混存，story 只认自己注册表里的 token；`removeProject` 只删自己那条。
- 生成批次（story-gen.js 挂页 + 任务面板 + 确认表单）是下一批；启用时把 `skill-templates-data.js` 一并挂进 `story/index.html`（它无 DOM 无副作用，可安全直载）。
