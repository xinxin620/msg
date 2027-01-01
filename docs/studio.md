# AI 创作工作台（studio/）+ 任务队列（tasks/）+ 数字人（motion/）

> 域记忆。AGENTS.md 路由到此，再进 `studio/assets/studio.js`、`tasks/assets/task-jobs.js` 头注释。键位见 `docs/keys.md`。

## 定位
零依赖外壳（IIFE 无构建）。frame 页：`canvas`/`assets`/`workshop`/`voices`/`story`/`human`/`game`/`publish`/`stocks`/`media`/`queue`/`templates`/`settings`。**只做外壳+路由**（能力在各页自身与 `server.py`，不代理 API/资产索引/工作流）。导演台/音色库/视频发布见 `docs/story.md`/`voices.md`/`publish.md`；素材页见 `docs/site.md`；「设置」＝画布弹窗整页化。

## 外壳
| 件 | 要点 |
| --- | --- |
| `studio.js` | `WORKSPACES` 唯一注册表（`frame` 带 `url`/`tabs`；`soon` 只渲染规划说明）。`buildUrl()` 只重写 `assets`，其余 frame `url` 自带版本参数。旧存已删 id → `findWorkspace` 回落首项 |
| `renderBar()` | 切 `canvas`/`settings`/`story`/`media`/`queue`/`human`/`workshop`/`voices` 时收起外壳工具条（各有整页顶栏，重复）；`.studio-bar[hidden]{display:none}` 必需（自身 `display:flex` 盖过 `hidden`） |
| `studio.css` | `--rail-width:216px`；`.rail-item` 常驻 1px 边框（hover 加深、激活 `--primary`+底色），默认只显标题、激活才显 `.item-body small`，状态徽标靠右。**边界线别用 `transparent`**（只剩 hover 可见＝踩过的坑），靠颜色区分 |
| `index.html` | 静态骨架（`#railList`/`#stageFrame`/工具条/`#soonTemplate`）+ 版本守卫自动重定向 |
| `ensureFrame()`/`activate()` | 每工作区只建一次 iframe，切走隐藏不销毁（保留工作流与已载索引），「重载」才强刷；当前工作区写 studio 状态键（见 `docs/keys.md`），hash `#canvas`/`#assets` 深链 |
| 根授权 | 导演台/数字人根授权唯一入口＝设置→常用五张卡（frame 内手势链直弹，见 `docs/story.md`）。`directory-changed` 收→转发 `notifyDirectoryChanged()` |
| `refreshDirChip()` | 只读回显授权态，从不覆盖已有授权 |
| 设置页顶栏 `TOP_TABS` | 「API设置 / 常用 / SKILL 模板」＝分区切换器；后续设置项在设置页内加分区，不增左栏 tab |

## 图片工坊域（`workshop/`）
- 组成：`index.html` + `workshop-data.js`（纯逻辑）+ `workshop.js`（视图）+ `workshop.css`。载 story-fs/story-img/task-jobs 复用层，**不载 usage-meter**（story/motion 同口径）。
- 卡＝一次出图任务：提示词+参考图（≤12）+后端（comfy/api）；一次生成＝新出一张并自动落盘（历史累积在卡内），每槽快照当次 `images[i].prompt`（详情可回看/「用这词」写回）；状态机 draft→queued→running→done|failed|stopped 与台账互转；每出一张＝台账一行（`work=card.id,segNo=i`）。
- 结果缩略逐槽可删（`res-x`，非 running 时出；done 已落盘＝确认后挪进 `<sub>/.trash/`（软删可复原，manifest 记原路径并同步记录.md），failed/stopped 清记录，槽空且卡 failed/stopped 回落 draft）。删卡/删槽走 `#confirmModal`；删卡有落盘文件＝三选（连卡目录进 .trash /只删记录/取消）。
- 结果缩略默认只露 **2 行**：`updateMoreChips()` 按 `offsetTop` 实测行口折叠（render/patchCard 后＋resize 防抖），超出留 9 图＋「+N」占位格＋底部「展开全部」条；展开后无收起（仅内存，刷新回折叠）。禁 `max-height` 裁。
- 卡上无提示词框，只有 `pc-promptbtn`（显首行）开 `#promptModal`：大编辑区 + 参考图/结果图缩略，点缩略图把**文件名插到光标处**；新建卡直接开此弹层。
- 主题行左常驻搜索框 `#searchInput`（`matchSearch` 按标题、空标题回落首行）。参数弹层对齐 `wfSheet`（分组胶囊/`card.auth`/☆置顶/常用+全部折叠；空值＝删键；播种同 `resolveOffGroups`）；分组/覆写按 path 全局共享（`workshop:wf-state`，卡字段＝快照）。
- 出图：`IMG.generateImageComfy({refs})`（refs 逐张 upload 本机→`applyRefImages`，无槽报错引导换流）/ `IMG.generateImage({refs})`；卡内逐张串行，ComfyUI 每张走池。模板卡 `workflowPath` 现解（boot/参数/生成前对账重播种）。
- 落盘：`<wroot:sub>/出图/<主题>/<卡id>/img-N.png + 记录.md`；`sub=effectiveSubdir("workshop")` 必读勿硬编码；同卡重跑 `nextImageName` 取下一空名不覆盖。未授根＝照常出图、仅页内预览+下载。
- takeover：comfy 选项行全局勾选默认开，落盘成功后删 ComfyUI 输出目录原件（契约见 `docs/story-image.md`）；`comfySource` 只存内存槽，未授根/落盘失败不触发。
- 卡片索引＝localStorage；**参考图/手动素材 blob 落 IndexedDB**（库键见 `docs/keys.md`，boot 按 rid 回填免重传）；结果排末「＋」(`res-add`，draft 也显) 挂本地素材 `card.extras`（≤12，仅展示不生成，逐格可删，随 2 行折叠）；素材/参考图缩略点开＝`#viewModal` 大图，结果图走 `#detailModal`。
- 重试双轨：卡上「重试未成张」直接跑；队列页 `requestRetry` → 本页逐卡 `takeRetries(card.id)` 消费（boot+visibility）。停止＝owner 页 ctrl.abort + 台账 `requestStop` 位（跨 frame）。姿势库拉参考：弹层内嵌 `gallery?embed=1&host=workshop`（`is-embed-host-studio` 隐发送钮⇒➤ 可见即取），asset-select→同源 fetch 成 blob。

## 数字人域（`motion/`）动作迁移分组
- 一组＝标签＋图池；驱动随段（`- 驱动：` 唯一真源）。段卡头秒数默认＝驱动长可改（`- 出片秒数：`；改过出 ↺，01 区全清）；动作迁移段卡时长盖面板秒数。`段.md` 头组行 `> 组: id || 名 ||  || 池`；无组行按连续同驱动聚组。切段表/段卡同分块折叠（组头条，未归组红）；换一条/摘掉只动本段。`refs/` 平铺按名，同名 `-2` 不覆盖，池 × 只摘名单。取参失败标红。
- 段卡「骨架出词」旁两下拉（空＝回落顶栏全局；落 `段.md` meta 行，时间线重建 carry）：骨架 `__none`＝本段不用，入口 `skelTplFor(seg)` 素材包+出词共用；背景档仅本段骨架含 `{{BG_TIER}}` 时显，`injectBgTier(text, bgTierFor(seg))`。
- 段卡逐段「存后删」勾选（同 02/03 默认开；契约见 story-image.md）。
- 出片后端可切（仅对口型；动作迁移恒 comfy）：api 走 `VID.generateVideo`（无音频入参＝嘴不对、只出画面，参考图截前 3 张），`generateSeg` 按 `useApi` 分叉；键见 keys.md。

## 任务队列域（`tasks/`）
- 组成：`index.html` + `tasks.js`（视图）+ `task-jobs.js`（登记层）+ `tasks.css`。素材浏览归 media/ 独立页（属主与三源机制见 `docs/site.md`）；页只剩队列。
- 队列视图：筛选（模块×状态胶囊）+ 列表 + 行详情（阶段步骤条/meta/失败原因/日志/停止·重试·去模块页）；2s ticker 常驻 + 监听台账键的 `storage` 事件（键名见 `docs/keys.md`）防抖 200ms 重绘；删除一律 confirm；空态分「从没跑过」/「筛选无结果」。静态页别做「后续接入」占位 tab，tab 只在有真实视图时存在。

## `task-jobs.js`（跨模块登记层，`window.__MS_TASK_JOBS__`）
- **真相源＝localStorage**，键分冷热：冷＝任务数组（行上限 120 先淘汰最老已结束；日志行独立配额 `MAX_LOGS` 60）；热＝心跳（2s）、停止、重试、`prompt_id→{id,base}`。**不落 `jobs.json`**：登记覆盖提交前失败行（那时无目录句柄）+ 队列页零授权列历史 + LS 跨 frame 自带 `storage` 推送；代价＝换浏览器丢台账（产物在盘，可接受）。
- 记录形状：`{id, module, work, segNo, label, status(queued/running/done/failed/stopped), stage, note, stages[], log[], startedAt, endedAt, error, meta}`；`meta` 固定 `backend/file/wf`。
- **页面级报错并入**：`logError(module, text, ctx)` 写一条 `kind:"log"` 轻量行（非任务，`stalled` 恒 false，30s 同文案去重）；各模块 `toast(msg, bad)` 的 bad 分支调用（story 传 `state.projectName`、motion 传 `state.cur.name` 作 work）。队列页「日志」筛选只看这些行；`list()` 里只在 `status:"logs"` 出现，不混进任务/全部。
- 阶段化进度取代假百分比：`STAGES.comfy`＝读工作流→上传→提交→排队→生成中→取回→落盘；`stage(id,name,note)` 同名只更尾注、换名才追加。**别画按耗时线性涨封顶 99% 的假条。** motion 真信号经 `generateVideoComfy(args)` 的 `onStage`/`onSubmit`/`onBackend` 回传（不传＝零变化）。`.gen-live` 只在「本页 busy」或「心跳活」时渲染。
- 「已中断」不落库：running/queued 且心跳超 20s＝`stalled`，读侧 `decorate()` 现算——不造假状态。
- 跨页停止：队列页写 stop 位 → owner 页取走 abort 本段（批量中**只掐本段继续跑下一段**）；owner 不在线→直接落 `stopped`。信号与 abort 解耦，写侧不等网络。
- 重试：队列页写 retry 意图（10 分钟过期）→ motion 开对应作品 `takeRetries(work)` 消费 → 勾该段＋**复用旧 id**，`reopen(id)` 清终态重跑同一行（日志留滚动历史）。
- ComfyUI 真实排队位（纯增强，探不到静默）：映射键 24h TTL 且独立于 job 行（job 会被多 frame 整写，嵌套易丢）；`probeComfy()` 只探出现过的 base，GET `/__comfy/queue?base=`＋`X-MS-Comfy-Key` 逐 profile；解析优先 `__MS_COMFY_POOL__.poolMembers/readComfyState`，缺模块自读配置兜底。
- motion 接入（右栏最小侵入）：`generateSeg` 开头登记（预检失败也留失败行）；批量先全量预登记 queued、整批续心跳、收尾把没跑到的标 stopped；「本次日志」从台账取本作品流水，无记录才退回内存 notes2。

## 消息契约（都校验 `event.origin === window.location.origin`；非同源退回整页重赋 `src`）
| 方向 | 消息 | 处理 |
| --- | --- | --- |
| 画布↔工作台 | 共用同一 IndexedDB 库/store | 同源 iframe 与顶层共享同一份授权记录，授权一次即可用 |
| 工作台→画布 | `manshiguang-studio` / `directory-changed` | `postMessage`＋`BroadcastChannel("manshiguang-canvas-bridge")`（独立标签页）；桥接层清 handle 缓存 |
| 工坊→画布插资产 | `asset-select` | `deliverToCanvas()` → 画布 `window.__MS_CANVAS_ASSET_HOST__.receiveAsset()`（`canvas/gallery-patch.js`）；未就绪先切过去延迟重试一次，仍失败显示中文提示**不静默成功** |
| 设置→画布重载 | `manshiguang-canvas-settings` / `apply-to-canvas` | 外壳 `applyCanvasSettings()` 只重置画布 iframe `src`；frame 未建直接返回（首载即读新配置）；设置页独立打开只提示手动刷新，**不伪造自动同步** |
| 导演台→外壳授权 | `manshiguang-story-embed` / `request-directory` | 顶层 `showDirectoryPicker({mode:"readwrite"})` 回 token；**只写 token 记录，绝不覆盖 `bridge:default`**；取消回 `cancelled:true`。完整契约见 `docs/story.md` |
| 导演台→设置定位 | `…/open-settings` | `focusSettingsSection("text-api")`：先 `activate("settings")`，未就绪挂 `load`+300ms 重试；设置页 `selectTopTab("api")`＋`pendingFocus` 持续 `tryFocusSection()` 调 `__MS_TEXT_API_PATCH__.open(true)`（400ms 节流防 observer 热循环） |
| 设置页「返回」 | `settings-back-target` / `settings-hello` / `settings-back` | 外壳在 `activate()` 前记 `settingsReturnId`（重复切不覆盖）并**由外壳推显隐与文案**（无来源则按钮保持隐藏）；设置页建栏时主动 `settings-hello` 要一次（冷启动会漏推）。story frame 只隐藏不销毁，回去即原界面 |

## 坑
- 跨 frame 消息有时序缺口：靠「就绪即推 + 未就绪挂 `load`+延时重试 + 子页主动 hello」三保险，别只发一次。
- 外壳的重复工具条会让四页出现双顶栏，收拢时记得 CSS 显式 `display:none`。
- 台账写侧一律不等网络；心跳/停止/重试独立小键，别每 2s 重写整个任务数组。
