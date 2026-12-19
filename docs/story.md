# 剧情导演台（story/）

> 域记忆·现状契约，按节读。流水线细则拆四子文档：生成 `docs/story-gen.md` · 出图 `docs/story-image.md` · 出图出片参数 `docs/story-params.md` · 出片 `docs/story-video.md`。
> 定位＝**项目/剧集管理 + 剧本专用查看**：只读写文件、渲染、组织，生成能力归 skills。
> 零依赖静态页（IIFE 无构建）；工作台 `story` 工作区的 frame 目标页（`?host=story` 嵌入，也可独立打开）。
> skill 格式契约以 `liang-skills` 源仓为准，`~/.claude/skills/*` 是滞后旧副本；内嵌骨架版本＝`canvas/skill-templates-data.js` 的 `BUILTIN_VERSION`。
> 「这条何时改的」用 `git log -S<标识符>`。**存储键位一律见 `docs/keys.md`**，本文只写机制。

## 组成
| 文件 | 职责 | 必须记住 |
| --- | --- | --- |
| `story/index.html` | 骨架 `#storyBody` `#backBtn` `#topTitle` `#storyToast` `#apiChip` + icon sprite + 版本守卫 | 脚本顺序见下 |
| `story-fs.js` | 文件层 `__MS_STORY_FS__` | 直连与画布同库同 store 的 IndexedDB；**不载 `web-bridge.js`**（避开其 fetch/图片 src 补丁副作用） |
| `story-render.js` | 纯函数解析层 `__MS_STORY_RENDER__` | vm 可离线加载测；解析口径与坑见 `docs/story-gen.md` |
| `story.js` | 外壳路由 + 单页工作台 + 确认台/出片卡/弹框 | — |
| `story-gen.js` | 生成层（复用画布文本 API 配置 + skill 骨架） | 导出 grep 源码 |
| `story-img.js` | 出图层 `__MS_STORY_IMG__` + ComfyUI 工作流/媒体注入共享件 | **必须晚于 `../canvas/yunwu-pricing.js`**；story-video 复用 IMG |
| `story-video.js` | 出片层（视频 API 请求体 + ComfyUI 视频工作流） | `buildVideoBody` 无音频字段 |
| `story.css` | 主题 | 与 studio 外壳同一套浅色 token（抄 `studio.css` `:root`），非深色 |

- 脚本顺序：`skill-templates-data` → `yunwu-pricing` → `story-fs` → `story-render` → `story-gen` → `story-img` → `story-video` → `story.js`（defer）。
- story-fs 导出根授权 / 项目 / IO / 环境四组函数（`__MS_STORY_FS__`，清单 grep 源码）。

## 导演台布局
项目内是**单页工作台**（不是「卡片列表点进项目」）。一个授权目录＝一部剧＝下拉一项。DOM 看 `story.js`。

- 结构：`.desk-bar`（项目下拉+刷新+增删）→ `.phase-cards`（`PHASES` 三卡：01 剧本创作 / 02 资产提炼与出图 / 03 分镜制作与出片，就绪态 `phaseReady()` 看该阶段视图文件是否存在）→ `.ep-row`（本集下拉 `state.activeEp`+文件计数+删本集）→ `.panel`（动作卡 `GEN_TASKS[phase]` + 查看区 `PHASE_VIEWS[phase]`）。深链 `?project=<token>` 直接载入。
- **任何局部刷新都不要 `renderDesk()`**：它重建整面板，抹掉正在生成的卡、把结果写进已脱离文档的旧 DOM。切 tab/保存/追加/禁用按钮只 `loadView(host)` 或就地改 DOM。
- `#apiChip`（`<button>`）＝文本 API 配置/模型/缺项，点击直达设置（嵌入态 postMessage `open-settings`，独立页 `window.open("../canvas/settings.html")`）。**徽标实时靠 `storage` 事件** → `refreshApiChip()`：iframe 只隐藏不销毁，切回不重跑 `renderDesk`，少这监听就永远显旧模型。

### 本集记忆与删集
- 按项目记住本集（active-ep 键带 token 后缀）；切集/导入/删集回落都调 `rememberActiveEp`。重进恢复上次停留的集，该集被删才回落最新一集。
- 「删除本集」＝真删磁盘 `剧集/EPxxx`（`FS.removeTree`：优先 `removeEntry(recursive:true)`，抛 TypeError 才手动下钻）；confirm 明写「永久删除」；删完 `scanEpisodes()` 重扫，EP 号空出，下次导入仍从最大号往后排。与「移除项目卡」（只删注册表、不动文件）是两回事。

### 自绘下拉 comboSelect(items)
原生 `<select>` 弹出层系统绘制、CSS 管不到，一律换 `comboSelect`（API/结构看 `story.js`）。只记坑：
- `.combo-list` 必须 `position:fixed`（逃 `.story-body{overflow:auto}` 裁剪）+ `.combo-list[hidden]{display:none}`（防 flex 覆盖）。
- 关面板只在 `!openCombo.el.contains(e.target)` 时触发：面板自身滚动也冒泡到 window，无条件关＝滚一下就没了。
- 使用点：`projectSelect`、`renderEpRow`、`epSelectWithNew`、genCard 输入/参考/骨架。`refSel` 是闭包变量（别 `querySelector`）。

### 项目卡与统计
未选项目时 `renderEmptyState()` 渲 `.desk-intro`。卡 `.project-card.pc-rich` **是 `div[role=button]`**（卡内放按钮，button 套 button 非法）。DOM 细节看 `story.js`。
- **root: 卡改名/删除＝动磁盘**：`moveEntry` 探测原生 `move()`（草案 API，Chrome 156 未挂出），缺则回退同根「复制→删源」（`copyTreeHandle`，失败不删源可重跑，`onFallback` 提示耗时）；改名同步注册表 token/name（`renameRootProject`），删除＝`removeTree` 真删夹清注册表（`removeRootProject`）。
- **webdir: 旧卡只动卡片**：句柄无可寻父目录。`renameProject` 同时改注册表条目与 idb 记录 `name`（缺一边读回旧名）；`duplicateProject` 只复制授权不复制文件。token 第三段＝授权时抓的文件夹名（`dirNameOf` 解出），显示名≠文件夹名时下拉补「显示名（指向 文件夹名）」。
- 统计 `scanProjectStats()`：`hasPermission`（只 query）→ `listDir(剧集)` → 各集并行 `listDirDetail(...,EP_FILE_NAMES)`（第三参 `onlyNames`：大目录逐文件 `getFile()` 拖慢）→ 单集读失败只少计一集。结果存会话内 `projectStats` Map，异步回填。
- **两个坑**：① 整体套 `withTimeout` 8 秒——IndexedDB 偶发被其他 frame 占锁时 `open` 不回调，try/catch 拦不住挂起的 Promise。② 回填时机：缓存命中时全程无 `await`，建卡循环里调用时 `card.isConnected` 仍 `false` 直接 return。

## 存储根模型（改这里前必读）
五条独立记录＝设置→常用五张卡（画布+导演台/数字人/图片工坊/音色库），唯一授权入口。

| 概念 | 现状 |
| --- | --- |
| 项目注册表 | `[{token,name,createdAt,lastOpened}]`，一个授权目录＝一部剧 |
| 目录 handle 记录 | `webdir:<uuid>:<encodeURIComponent(文件夹名)>`；**只写自己的 token 记录，绝不覆盖画布默认目录记录**（否则换项目连画布资产目录一起改掉） |
| 多域独立根 | `ROOT_KEYS={story,motion,workshop,voices}`；voices 暂无消费页＝占位授权 |
| 根相对 token | `root:`/`mroot:`/`wroot:`/`vroot:`＋相对路径；`domainOfToken` 遍历前缀分流；根 API 带 `domain` 参 |
| 根内子层 | 层名表 `SUBDIR_LAYERS`；**容器即根塌陷**：授权根名==层名→子层空，快照 `record.subdir`（读侧 `effectiveSubdir`） |
| 咽喉函数 | `rootHandle`/`hasPermission` 已分支：`root:` 走 `resolveRootTokenHandle`；`hasPermission` 只查根句柄 read 权限不弹窗 |
| 画布链 | web-bridge / 画布默认目录 / `server.py` **没动** |

### 根授权
- `pickRootDirectory(domain)` **只走当前 frame 手势栈直调 `showDirectoryPicker`，且必须是该函数首个 await**：前置 idb 读取/confirm/prompt 会耗尽 transient activation（＝「点确认后不再弹框」）。story/motion/settings 三 iframe 与工作台**同源**，直接弹即可；**委托别的窗口在 `postMessage` 回调里弹必被拒**（`NotAllowedError`）。
- 成功后向顶层发 `directory-changed`（studio 转发所有 frame 重读根/重扫）。
- **FSA 不能限制 `showDirectoryPicker` 可选范围**（无 root 白名单参数）：能选到任意盘是安全模型、非 bug。守卫做在选完之后：当前根或其子目录放行，根外先 `confirm`，取消＝旧根不动。`isWithinRoot` 自根 BFS（限深 4/预算 600）`isSameEntry` 比对。
- story-fs 拆 `pickRootHandle`（只弹不写库）+ `saveRootHandle`（写库 + 广播），`pickRootDirectory` 仍合成两步（老调用方零改动）。
- 各卡弹框各自 `startIn`＝自己上次句柄（不传时 Chrome 全局共享「上次位置」会串门）；**picker 前零 await**（`startIn` 须同步可得）。

### 设置页存储根卡（×4）
- 实现＝`settings-page-patch.js` 的 `ensureStorageRootsCards`，**仅 `html.ms-settings-page` 生效**。样式/锚点定序/「查看目录」退化口径见 `docs/canvas-settings.md`。
- ⚠ **锚点必须让开 API 存储卡**：两补丁抢同一插槽会每帧互踢重挂（实测 120 次/秒），真鼠标 click/hover 全灭。定序见 `docs/canvas-settings.md`。
- 按钮直调 `FS.pickRootDirectory(domain)`，各带徽标（灰/绿/琥珀）。

### 目录即项目：对账与免弹框新建
- `reconcileProjects()`（`boot()` 里 `hasRoot()` 为真才跑）：逐张 `webdir:` 卡 `isSameEntry` 比对 `根\导演台\<卡名>`（塌陷态 `根\<卡名>`），**且含 `剧集/`** 才换成对应 `root:` token（不搬文件、删旧 token）；对不上/缺 `剧集/` 原样保留（双轨）。
- `syncRootProjects(domain)`：已授根扫项目层补未注册根卡（塌陷态扫根自身、跳过同名层夹＝残留）；顺带 **prune** 旧形态卡（层前缀与 `subdir` 快照不符→剥/废，不搬文件），boot 幂等自愈。返回 `{added,pruned,reason}`，失败 `reportSync` 报人话。
- `addProject()` 两段式：未授根第一次点＝直接授权；已授根＝`prompt` 填名（`safeProjectName` 滤非法字符）→ 同名卡复用 → `ensureRootSubdir(层名/<名>)`（塌陷态 `<名>`；零系统框）→ 挂根 token 卡。
- motion（数字人页）：`mroot:` 两层「项目→作品」：作品路径＝`projPath`＝"项目/作品" 进 `workRel` 漏斗；前缀层（`motionPrefixFor` 快照）直接子夹内含 `作品.md`＝散作品归虚拟「未归类」，否则＝项目夹（`项目.md` 占位落盘）。
  旧 `webdir:`/`root:` 卡 `flat` 单层、恒带 `数字人/` 不误塌；扫描 `DATA.scanLayout`，收纳 `moveWork`＝复制后删源；视图 projects|works|work，**页内无换根按钮**（入口＝设置→常用）。
  作品列表顶部按「分支」chip 筛选（全部/MV/讲解/脱口秀/动作迁移/未选分支），只列当前项目实际存在的档；筛选态存内存，换项目即复位。
- **已授根后列表只认本域根卡**：`loadProjects` 在 hasRoot 时按 `domainOfToken` 过滤，旧 `webdir:` 卡与别域根卡隐藏；撤销根授权即回双轨视图。

## 剧集目录结构
`<root>/剧集/EPxxx/` 下文件名精确匹配（大小写敏感，清单＝源码 `EP_FILE_NAMES`）各 `.md` + 目录 `assets/` `voices/` `videos/` `videos/manual/`。缺失显「缺」，不放假数据。
- 删除分两轨（`deleteProject`，见上）；画布授权记录不受影响，token 与画布资产同 store 混存。

## 消息契约
| 方向 | 报文 |
| --- | --- |
| story → 外壳 | `request-directory`（**项目目录**授权委托；根授权不走这条）、`open-settings`（点 `#apiChip`） |
| 外壳 → story | `directory-result`（`requestId,ok,token,name\|error`）；取消回 `cancelled:true`，story 侧静默返回 |
| story → 顶层 | `directory-changed`（授权成功广播重扫） |

- 报文 `source` 与外壳处理链（`handleStoryDirectoryRequest`、`focusSettingsSection("text-api")`、设置页 `selectTopTab`+轮询开文本 API）见 `docs/studio.md`、`docs/canvas-settings.md`。
- story 独立标签页（`FS.isEmbedded()` 为假）不走 postMessage：直接顶层 `showDirectoryPicker` / `window.open` 设置页。

## 通用坑
- **原生错误必须过 `friendlyError`**：File System Access 抛英文 `NotFoundError` 等，直接上界面就是英文长句；fs 层读写入口统一 catch 翻中文。
  **保留原生 `name`（`withName`）**，调用层才能区分「不存在」与真错误——典型：新授权空目录没有 `剧集/`，`NotFoundError` 视为 0 集（显「暂无剧集」），不算「读取失败」。
- `fileMeta.lastModified` 是缓存元数据，可能滞后磁盘；别写成「实时」。逐集探测文件存在性＝每集一次 `listDir`，剧集上千要改懒探测（现状不需要）。
- ComfyUI 选机唯一在 `canvas/comfy-pool.js`：见 AGENTS.md 硬边界与 `docs/canvas-comfy.md`。
