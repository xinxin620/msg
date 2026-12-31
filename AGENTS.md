# Repository Guidelines（路由索引）

> `msg` 给 AI 的入口，**只做路由 + 硬边界**：按索引读 `docs/<域>.md`，再进源文件头注释与代码。冲突以代码与实测为准，同一变更内修正本文与对应 docs。

## 路由表（你提到什么 → 读什么）
| 你提到 | 先读 | 再进 |
| --- | --- | --- |
| 画布 / 工作流 / 素材上传 / 视频节点 | `docs/canvas.md`（子文档索引在顶部） | `canvas/*.js`（各补丁头注释）、`web-bridge.js` |
| ComfyUI 池 / 节点卡 / 参数面板 | `docs/canvas-comfy.md` | `canvas/comfy-*.js` |
| 图片·文本·视频·语音 API 配置 / 模型下拉 | `docs/canvas-api.md` | `canvas/*-api-patch.js`、`api-profiles-patch.js` |
| 云雾计价 / 分组 / 用量统计 | `docs/canvas-billing.md` | `canvas/yunwu-pricing.js`、`usage-meter-patch.js` |
| 设置整页（顶栏分区 / 五张存储根卡） | `docs/canvas-settings.md` | `canvas/settings.html`+`settings-page-patch.js` |
| 画布节点 inspector / 连线放行 / 小地图 | `docs/canvas-nodes.md` | `canvas/*-inspector-patch.js`、`*-node-patch.js` |
| 姿势库 / 资产库 / 姿势·服装·人像 / 嵌入 | `docs/gallery.md` | `gallery/assets/gallery.js`、`gallery.css` |
| 工作台 / studio / 目录授权 / 工作区 / 任务队列 / 图片工坊 / 数字人动作迁移分组 / 视频发布（备稿·草稿·日历·账号） | `docs/studio.md`、`docs/publish.md` | `studio/assets/studio.js`、`publish/assets/*.js`、`workshop/assets/*.js`、`tasks/assets/task-jobs.js` |
| 音色库 / 音色卡 / 试听 / TTS 合成 | `docs/voices.md` | `voices/assets/voice-*.js`、`voices/assets/voices.js` |
| 剧情导演台 / 项目管理 / 制作流水线（导入小说·小说转剧本·资产提取·剧本转分镜）/ 剧集树 / 剧本查看渲染 | `docs/story.md` | `story/assets/story*.js`、`story/index.html` |
| 游戏中心 / 看背影识人 / 小游戏 / 背影素材 / 战绩榜 | `docs/game.md` | `game/assets/game.js`、`game/data/roster.json` |
| 股票分析 / 自选 / K线 / 行情 / 技术指标 | `docs/stocks.md` | `stocks/assets/stocks*.js` |
| 主站 / 首页 / 番剧 / 收藏 / 排播 / 网站大全 / 素材管理（media/ 独立页，主站与工作台共用）/ 番剧海报 | `docs/site.md` | `index.html` + `assets/app.js`、`media/`、`assets/media-fsa.js`、枚举端点 `server.py` `__media_index` |
| 回归验收项 | `docs/accept/<域>.md`（索引 `docs/accept/index.md`） | — |
| 存储键名 | `docs/keys.md`（**唯一键位表**，别处只引用） | — |
| 长期约定 / 踩坑总则 / 视觉 | `docs/conventions.md` | — |
| 某条改动的动机/时间 | `git log`（`-S<标识符>` 定位）；人读版本说明另写 `CHANGELOG.md` | — |

## 省 token 写代码模式（用户已启用，默认遵守）
1. 无开场白、无多余说明，优先直接贴代码。
2. 注释极简，只保留必要注释，不写冗余讲解。
3. 问题明确时只返回可运行代码；需改动就只贴变更片段（diff 优先）。
4. 报错排查：精简定位，只给关键排查点 + 修复代码。
5. 未指定版本/环境时，沿用之前环境栈。
6. 不用「下面是代码」这类前缀。

## 硬边界（必须记住，不展开）
- `canvas/assets/index-*.js|.css` **只读禁改**，升级整体替换 + 重核桥接契约。
- ComfyUI 多后端池：配置键 `canvas-comfyui`（见 docs/keys.md；`activeId`+`poolIds`+profiles），**选机/解析唯一在 `canvas/comfy-pool.js`**（`__MS_COMFY_POOL__`，五页共用，含音色库）。
  池内并行、**单机队列仍串行**；上传/提交/取结果钉同一台；`/__comfy_cleanup/` 只清本机。
- 浏览器读不了任意 Windows 绝对路径；`webdir:<uuid>` 是 handle 键非路径。
  `showDirectoryPicker()` 须在**发起点击的那个 JS 上下文、其首个 `await` 前同步调用**（transient user activation）。
  同源 iframe 在自身点击栈内直调一样能弹（`web-bridge.pickApiConfigDirectory`、`story-fs.pickRootDirectory` 实证）；
  **委托别的窗口在 `postMessage` 回调里弹必被拒**（无用户激活，抛 `NotAllowedError`）。别用跨窗口代理绕开本可同源的授权。
- 无 Java/Spring/MySQL/消息队列，无数据库表；状态全在浏览器存储 + `C:\Users\liliang\msg`（明文 API 配置文件只放本人可控目录）。
- 本地起停：`start.bat`/`stop.bat` → `python server.py 4173`（`/__health`、`/__open_folder`、`/__gallery_asset/`、`/__media/`、`/__media_index/`、`/__data/`、`/__comfy/`、`/__comfy_cleanup/`、`/__textapi/`）。
- 站点数据在 `data/{anime,schedule,websites,community}.json`（app.js 启动 fetch；改 `server.py` 须重启，改 JSON 刷新即生效）。**主站无「数据管理」tab**，直接编辑 JSON。三源素材细节见 `docs/site.md`。
- **存储根模型**：五条独立记录，**唯一授权入口＝设置→常用五张卡**：
  画布 `bridge:default`、导演台根 `bridge:root`（`root:`）、数字人根 `bridge:motion`（`mroot:`）、图片工坊根 `bridge:workshop`（`wroot:`）、音色库根 `bridge:voices`（`vroot:`）。
  子层 `导演台/<项目>`、数字人两层 `数字人/<项目>/<作品>`（层判别与收纳见 `docs/story.md`）默认保留，**授权目录名==层名时塌陷为容器（决策快照进记录 `subdir`，motion 塌陷仅 `mroot:`，旧 `webdir:` 恒带层且单层只读）**；已授根时新建项目＝填名建文件夹免弹框（**picker 必须是 handler 首个 await**）；换根选「当前根外」目录先 confirm。
- 存储键位：`docs/keys.md`（唯一表）；实体字段见各 `docs/<域>.md`。
- 编码：文案/文档简体中文，标识符英文；IIFE/`const`/命名函数/`data-*`；React 容器只追加 DOM+CSS `order` 排序且可重入；桥接拒绝 `throw new Error(中文)` 不静默成功；一次性脚本放 `_scratch/`。

## 文档分工（每类事实只有一个属主）
| 文件 | 属主内容 | 不写什么 |
| --- | --- | --- |
| `AGENTS.md` | 路由 + 硬边界 | 域机制（超两三句就下沉） |
| `docs/<域>.md` | 该域机制/契约/坑 | 版本号、变更经过、键名清单 |
| `docs/<域>-<子>.md` | 域内超 12KB 拆出的子机制（canvas/story 家族） | 域主文件已写的总览、跨域事实 |
| `docs/keys.md` | **存储键名注册表（唯一）** | 机制解释 |
| `docs/conventions.md` | 长期决策、约定、踩坑总则、视觉 | 架构与键位 |
| `docs/accept/<域>.md` | 「入口 → 预期现象」 | 机制、历史 |
| `README.md` | 用户用法 | 实现细节 |
| `CHANGELOG.md` | 人读的版本说明（仅发版时手写；`git log` 是权威） | 契约、机制 |

引用不复制：别处出现的同一事实压成一行 `见 <属主>`。

## 文档维护规则（防膨胀，硬性）
1. **只增不减 = bug**。更新文档＝改/删/迁；新增条目前先 grep 同标识符，已有就地改写，不另起一段。
2. **每天/每周的流水不进文档**：`git log` 是唯一权威；需要人读的版本说明另写 `CHANGELOG.md`（仅在发版时手写）。
3. **提炼词**：单行 ≤300 字符、单节 ≤3KB；删虚词套话、并行字段改表格、长叙述改 `A→B→C`；超出就拆节或下沉到更细的属主，不靠新开文件腾地方。
4. **上限（`python docs/lint.py` 可查，超标 exit 2）**：`AGENTS.md` ≤8KB、`README.md` ≤6KB、`docs/accept/*` ≤4KB、其他 `docs/*.md` ≤12KB。
5. **建域 docs 的条件**：① ≥3 源文件协同；② ≥5 条踩坑/契约；③ 常被单独提问。三者不齐就别建，路由表一行足够。新增域后把本表加一行。
6. 淘汰机制：条目一旦被当前代码证伪或已被代码取代，**直接删**（不做「移到底部」——移到底部等于没删）。