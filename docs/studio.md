# AI 创作工作台（studio/）+ 任务台账（tasks/）+ 数字人（motion/）

> 域记忆。AGENTS.md 路由到此，再进 `studio/assets/studio.js`、`tasks/assets/task-jobs.js` 头注释。键位见 `docs/keys.md`。

## 定位
零依赖外壳（IIFE 无构建）。frame 九页：`canvas`/`assets`/`workshop`/`voices`/`story`/`human`/`game`/`settings`/`tasks`。**只做外壳+路由**（能力在各页自身与 `server.py`，不代理 API 配置/资产索引/工作流）。导演台见 `docs/story.md`；音色库见 `docs/voices.md`；「设置」＝画布弹窗整页化，配置与画布同源。

## 外壳
| 件 | 要点 |
| --- | --- |
| `studio.js` | `WORKSPACES` 唯一注册表（`frame` 带 `url`/`tabs`；`soon` 只渲染规划说明）。`buildUrl()` 只重写 `assets`，其余 frame 的 `url` 自带版本参数。旧存储存过已删 id → `findWorkspace` 回落首项 |
| `renderBar()` | 切 `canvas`/`settings`/`story`/`tasks`/`human`/`workshop`/`voices` 时整行收起外壳工具条（各有整页顶栏，重复信息）；`.studio-bar[hidden]{display:none}` 必需（自身 `display:flex` 会盖掉 `hidden`） |
| `studio.css` | `--rail-width:216px`；`.rail-item` 常驻 1px 边框（hover 加深、激活 `--primary`+底色），默认只显标题、激活才显 `.item-body small`，状态徽标靠右。**边界线别用 `transparent`**（只剩 hover 可见＝踩过的坑），靠颜色区分 |
| `index.html` | 静态骨架（`#railList`/`#stageFrame`/工具条/`#soonTemplate`）+ 版本守卫自动重定向 |
| `ensureFrame()`/`activate()` | 每工作区只建一次 iframe，切走隐藏不销毁（保留工作流与已载索引），「重载」才强刷；当前工作区写 studio 状态键（见 `docs/keys.md`），hash `#canvas`/`#assets` 深链 |
| 根授权 | 左下 chip 与其顶层代理已删——导演台/数字人根授权唯一入口＝设置→常用五张卡（frame 内手势链直弹，见 `docs/story.md`）。`directory-changed` 仍收→转发 `notifyDirectoryChanged()`；项目目录代理 `request-directory` 仍在 |
| `refreshDirChip()` | 只读回显授权态，从不覆盖已有授权 |
| 设置页顶栏 `TOP_TABS` | 「API设置 / 常用 / SKILL 模板」＝分区切换器；后续设置项在设置页内加分区，不增左栏 tab |

## 图片工坊域（`workshop/`）
- 组成：`index.html` + `workshop-data.js`（纯逻辑）+ `workshop.js`（视图）+ `workshop.css`（同 story 浅色 token，禁紫）。载 story-fs/story-img/task-jobs 复用层，**不载 usage-meter**（story/motion 同口径）。
- 卡＝一次出图任务：提示词+参考图（≤12）+后端（comfy/api）；一次生成＝新出一张并自动落盘（历史累积在卡内），每槽快照当次 `images[i].prompt`（详情可回看/「用这词」写回）；状态机 draft→queued→running→done|failed|stopped 与台账互转；每出一张＝台账一行（`work=card.id,segNo=i`）。
- 结果缩略逐槽可删（`res-x`，非 running 时出；done 移出卡片磁盘留，failed/stopped 清记录，槽删空且卡 failed/stopped 回落 draft）。**删卡/删槽走页内确认弹层** `#confirmModal`——原生 confirm 会被 iframe/「禁止再创建对话框」静默吞。
- 卡片结果缩略默认只露 **2 行**：`updateMoreChips()` 按 `offsetTop` 实测行口折叠（render/patchCard 后＋resize 防抖），超出补 `.res-more` 展开（`expandedCards` 仅内存）。禁 `max-height` 裁（每行张数随卡宽变）。
- 卡上无提示词框，只有 `pc-promptbtn`（显首行预览）开 `#promptModal`：大编辑区 + 参考图/结果图缩略，点缩略图把**文件名插到光标处**（工作流按名引素材）；新建卡直接开此弹层。
- 主题行左常驻搜索框 `#searchInput`（`matchSearch` 按标题、空标题回落首行）。参数弹层对齐 `wfSheet`（分组胶囊/`card.auth`/☆置顶 `workshop:wf-pins`/常用+全部折叠；`edits` 空值＝删键；播种同 `resolveOffGroups`）；`#paramsClear` 只清 `edits`。
- 出图：`IMG.generateImageComfy({refs})`（refs 逐张 upload 本机→`applyRefImages`，无槽报错引导换流）/ `IMG.generateImage({refs})`（API 后端亦喂参考图，通道与限张见 `docs/story-image.md`）；卡内逐张串行，ComfyUI 每张走池（无假进度）。
- 落盘：`<wroot:sub>/出图/<主题>/<卡id>/img-N.png + 记录.md`；`sub=effectiveSubdir("workshop")` 必读勿硬编码；同卡重跑 `nextImageName` 取下一空名不覆盖。未授根＝照常出图、仅页内预览+下载。
- takeover：comfy 选项行全局勾选默认开，落盘成功后删 ComfyUI 输出目录原件（契约见 `docs/story-image.md`）；`comfySource` 只存内存槽，未授根/落盘失败绝不触发。
- 卡片索引＝localStorage（≤80 卡）；**参考图 blob 落 IndexedDB**（库 `manshiguang-workshop-refs`/store `blobs`，LS 只存 `{name,rid}`，boot 按 rid 回填免重传；删槽/卡即删＋孤儿清扫）；结果回显优先内存 blob，缺则 `readBlob` 现取。
- 重试双轨：卡上「重试未成张」直接跑；队列页 `requestRetry` → 本页逐卡 `takeRetries(card.id)` 消费（boot+visibility）。停止＝owner 页 ctrl.abort + 台账 `requestStop` 位（跨 frame）。
- 姿势库拉参考：弹层内嵌 `gallery?embed=1&host=workshop`（gallery HOST 白名单含 workshop；`is-embed-host-studio` 才隐发送钮→workshop 下 ➤ 可见即取），asset-select 消息→同源 fetch 成 blob。

## 任务台账域（`tasks/`）
- 组成：`index.html` + `assets/tasks.js`（视图）+ `assets/tasks-data.js`（纯逻辑，双导出可 node require）+ `tasks.css`。
- **复用导演台两个纯逻辑层**：直载 `../story/assets/story-fs.js`（`__MS_STORY_FS__`）+ `story-render.js`（`__MS_STORY_RENDER__`）——两者零 `document.` 引用；**绝不载 `story.js`**（boot 抓 DOM）。
- 汇总视图（`DATA.scanAll(fs,render)`）：逐项目 `hasPermission` 先筛（未授权绝不调 `listDir`）→ `listDir("剧集")` → 各集并行 `listDirDetail` + 读 `H3分镜.md`/`资产生图提示词.md` 经 `parseH3`/`parseAssetPrompts` 取单元/IMG-ID
  → `listDir` 资产/成片目录按 ID 精确匹配（口径同 story `adoptedMap`：mtime 优先、`-N` 兜底、前缀不吞）→ 四列完成度（剧本/分镜/资产图/成片；成片＝`videos/`+`videos/manual/` 并集）
  → 单集失败只少计一集、缺 `剧集/` 当 0 集、`withTimeout 8000` 防 IDB 占锁。**只读，不写文件、不改 story 状态**。
- 产物弹层：`scanEpisode` 回带 `unitIds/assetIds/videoFiles` 等，配 `groupAssets`/`groupVideos`/`assetDir`/`videoDir` 纯函数；`epRow` 资产/成片列渲染成 `artifactEntry` 入口卡（**affordance 必须显式**，只加 `cursor:pointer` 被反馈「看不出能点」）→ `openArtifacts`。blob **点开才 `FS.readBlob`+`createObjectURL`**，关闭/Esc/重扫统一 revoke。
- 首页即汇总：`DATA.projectStats(p)` 驱动页顶 `.stat-bar` 四格 + 项目卡头 `.pipe` 四段徽标（绿=齐 蓝=部分 琥珀=0有需求 灰=无数据）；0 集项目 `.is-empty` 弱化。**教训：静态页别做「后续接入」占位 tab，tab 只在有真实视图时存在。**
- 队列视图：筛选（模块×状态胶囊）+ 列表 + 行详情（阶段步骤条/meta/失败原因/日志/停止·重试·去模块页）；2s ticker 仅在本 tab 且有 live 行时跑，离开即 `clearInterval`＋摘 `storage` 监听；`storage` 防抖 200ms 重绘；删除一律 confirm；空态分「从没跑过」/「筛选无结果」。

## `task-jobs.js`（跨模块登记层，`window.__MS_TASK_JOBS__`）
- **真相源＝localStorage**，键分冷热：冷＝任务数组（上限 120，先淘汰最老已结束）；热＝心跳（2s）、停止、重试、`prompt_id→{id,base}`。**不落 `jobs.json`**：登记要覆盖提交前失败行（那刻无目录句柄）+ 队列页零授权列历史 + 同源 LS 跨 frame 自带 `storage` 推送；代价＝换浏览器丢台账（产物在盘，可接受）。
- 记录形状：`{id, module, work, segNo, label, status(queued/running/done/failed/stopped), stage, note, stages[], log[], startedAt, endedAt, error, meta}`；`meta` 固定 `backend/file/wf`。
- 阶段化进度取代假百分比：`STAGES.comfy`＝读工作流→上传素材→提交→排队→生成中→取回→落盘；`stage(id,name,note)` 同名只更新尾注，换名才追加。**别画按耗时线性涨封顶 99% 的假条。** motion 真信号经 `generateVideoComfy(args)` 的可选回调 `onStage`/`onSubmit`/`onBackend` 回传（不传＝零变化）。`.gen-live` 只在「本页 busy」或「心跳活」时渲染。
- 「已中断」不落库：running/queued 且心跳超 20s＝`stalled`，读侧 `decorate()` 现算——不造假状态。
- 跨页停止：队列页写 stop 位 → owner 页取走 abort 本段（批量中**只掐本段继续跑下一段**）；owner 不在线→直接落 `stopped`。信号与 abort 解耦，写侧不等网络。
- 重试：队列页写 retry 意图（10 分钟过期）→ motion 开对应作品 `takeRetries(work)` 消费 → 勾该段＋**复用旧 id**，`reopen(id)` 清终态重跑同一行（日志留滚动历史）。
- ComfyUI 真实排队位（纯增强，探不到静默）：映射键 24h TTL 且独立于 job 行（job 会被多 frame 整写，嵌套易丢）；`probeComfy()` 只探出现过的 base，GET `/__comfy/queue?base=`＋`X-MS-Comfy-Key` 逐 profile；解析优先 `__MS_COMFY_POOL__.poolMembers/readComfyState`，缺模块自读配置兜底。
- motion 接入（右栏最小侵入）：`generateSeg` 开头登记（预检失败也留失败行）；批量先全量预登记 queued、整批续心跳、收尾把没跑到的标 stopped；「本次日志」改从台账取本作品流水，无记录才退回内存 notes2。

## 消息契约（都校验 `event.origin === window.location.origin`；非同源退回整页重赋 `src`）
| 方向 | 消息 | 处理 |
| --- | --- | --- |
| 画布↔工作台 | 共用同一 IndexedDB 库/store | 同源 iframe 与顶层共享同一份授权记录，授权一次即可用 |
| 工作台→画布 | `manshiguang-studio` / `directory-changed` | `postMessage`＋`BroadcastChannel("manshiguang-canvas-bridge")`（独立标签页）；桥接层清 handle 缓存 |
| 工坊→画布插资产 | `asset-select` | `deliverToCanvas()` → 画布 `window.__MS_CANVAS_ASSET_HOST__.receiveAsset()`（`canvas/gallery-patch.js`）；未就绪先切过去延迟重试一次，仍失败显示中文提示**不静默成功**；最终走画布同一条隐藏 file input 流程 |
| 设置→画布重载 | `manshiguang-canvas-settings` / `apply-to-canvas` | 外壳 `applyCanvasSettings()` 只重置画布 iframe `src`；画布 frame 未建则直接返回（首载即读新配置）；设置页独立打开时只提示手动刷新，**不伪造自动同步** |
| 导演台→外壳授权 | `manshiguang-story-embed` / `request-directory` | 顶层 `showDirectoryPicker({mode:"readwrite"})` 回 token；**只写 token 记录，绝不覆盖 `bridge:default`**；取消回 `cancelled:true`。完整契约见 `docs/story.md` |
| 导演台→设置定位 | `…/open-settings` | `focusSettingsSection("text-api")`：先 `activate("settings")`，未就绪挂 `load`+300ms 重试；设置页 `selectTopTab("api")`＋`pendingFocus` 持续 `tryFocusSection()` 调 `__MS_TEXT_API_PATCH__.open(true)`（400ms 节流防 observer 热循环） |
| 设置页「返回」 | `settings-back-target` / `settings-hello` / `settings-back` | 外壳在 `activate()` 前记 `settingsReturnId`（重复切不覆盖）并**由外壳推显隐与文案**（无来源则按钮保持隐藏）；设置页建栏时主动 `settings-hello` 要一次（冷启动会漏推）。story frame 只隐藏不销毁，回去即原界面 |

## 坑
- 跨 frame 消息有时序缺口：靠「就绪即推 + 未就绪挂 `load`+延时重试 + 子页主动 hello」三保险，别只发一次。
- 外壳的重复工具条会让四页出现双顶栏，收拢时记得 CSS 显式 `display:none`。
- 台账写侧一律不等网络；心跳/停止/重试独立小键，别每 2s 重写整个任务数组。
