# 存储键注册表（唯一属主）

> 本文件是**键名唯一清单**：别处（`docs/<域>.md`、accept、AGENTS）只写「键位见 `docs/keys.md`」，不复述键名。新增/改名键必须同步这里。
> 键名权威来源＝代码（`grep -rn "manshiguang:" --include=*.js`），本表按域汇总；语义细节属各域文档。

## 作用域约定
| 前缀 | 介质 | 说明 |
| --- | --- | --- |
| `manshiguang:` | localStorage | 全站统一前缀；同前缀的 CustomEvent 名（如 `manshiguang:comfy-changed`）不是键，属代码标识符 |
| `manshiguang:` | BroadcastChannel | `asset-transfer`（资产库↔画布/导演台搬运） |
| `webdir:<uuid>` | IndexedDB 句柄记录 | FSA 目录句柄的键（**不是路径**） |
| `root:` / `mroot:` | 同上 token 前缀 | 导演台根 / 数字人根内 token；相对路径是否带层名取决于根记录 `subdir` 快照（可空＝容器即根） |
| `data/*.json` | 磁盘 | 站点数据（anime/schedule/websites/community） |
| `C:\Users\liliang\msg` | 磁盘 | 明文 API 配置、导出物（仅本人可控目录） |

## 主站（`assets/app.js`）
`manshiguang:favorites` · `progress` · `topic-likes` · `topic-saved` · `checkin` · `reminders`

## 画布（`canvas/*.js`）
| 键（省略 `manshiguang:`） | 属主源文件 | 用途 |
| --- | --- | --- |
| `canvas-api-profiles` | `api-profiles-patch.js` | 图片 API 多套 profile |
| `canvas-text-api-profiles` | `text-api-patch.js` | 文本 API profile（导演台复用） |
| `canvas-video-api-profiles` | `video-api-patch.js` | 视频 API profile |
| `canvas-voice-api-profiles` | `voice-api-patch.js` | 语音 API profile |
| `canvas-api-storage` | `api-profiles-patch.js` | API 配置目录模式（固定目录/句柄） |
| `canvas-comfyui` | `comfy-pool.js` | ComfyUI 池：`activeId`+`poolIds`+profiles |
| `wf-seed-last` | `comfy-workflow.js` | 「生成后控制」递增/递减记忆：{工作流路径:{"节点:键": 上次提交值}}，四页共用 |
| `canvas-comfy-takeover` | `comfy-patch.js` | 桥接接管开关 |
| `canvas-comfy-dismissed` / `-sheet-v2` / `-pins` | `comfy-node-patch.js` | 视频节点：关闭提示 / 面板偏好 / 置顶 |
| `canvas-model-choice` | `model-patch.js` | 当前选中模型 |
| `canvas-skill-templates` | `settings-skill-patch.js` | 自定义 skill 模板（导演台同源） |
| `canvas-usage` | `usage-meter-patch.js` | 按日调用计数，留 90 天 |
| `canvas-usage-prices` | `usage-meter-patch.js` | 可编辑价目覆盖 |
| `canvas-yunwu-group` / `-groups` / `-key-groups` | `yunwu-pricing.js` | 当前分组 / 我的分组 / 该 Key 开通分组 |
| `canvas-yunwu-list-filter` | `api-profiles-patch.js` | 云雾模型列表筛选 |
| `settings-last-section` | `settings-page-patch.js` | 设置页侧栏分区记忆 |
| `storage-migrated-at` / `storage-migration-reloads` | `storage-migration.js` | 迁移标记 / 重载护栏 |
| `canvas-qingyu*` | `storage-migration.js` | 已迁移旧键前缀（仅出现在迁移器） |
| `canvas-comfyui`（只读拼装） | `tasks/assets/task-jobs.js` | 任务页打 ComfyUI 代理 |

## 导演台 / 数字人（`story/`、`motion/`）
| 键（省略 `manshiguang:`） | 属主源文件 | 用途 |
| --- | --- | --- |
| `story:spec-image` · `story:grid-size` | `story.js` | 设定图规格 / 九宫格尺寸 |
| `story:assets-mode` | `story.js` | 资产卡档位 `visual`/`prompts` |
| `story:active-ep:<token>` | `story.js` | 每项目当前剧集（带 token 后缀） |
| `story:comfy-concurrency` | `story.js` | 出图并发 |
| `story:confirm-*` | `story.js` | 定稿链路参数：`backend`/`api`/`image-params`/`comfy-workflow`（选择 token）/`comfy-params`/`comfy-offgroups`/`comfy-authoritative`/`comfy-takeover`（新卡默认值）/`unit-takeover`（逐卡「存后删」覆写） |
| `story:video-*` | `story.js` | 视频链路参数：`backend`/`api`/`resolution`/`params`/`unit-duration`/`unit-takeover`（逐镜「存后删」覆写）/`comfy-workflow`（选择 token）/`comfy-params`/`comfy-offgroups`/`comfy-authoritative`/`comfy-takeover`（新卡默认值）/`skeleton`（提示词骨架） |
| `story:manual-assets` | `story.js` | 手加资产（带前缀，按项目扩展） |
| `motion:wf` · `offgroups` · `wfparams` · `wf-pins` · `auth` · `skeleton` · `bgtier` · `project` · `proj` · `grid` · `recent` | `motion.js` | 工作流参数；`wf`＝选择器 token（`tpl:<id>@<模式序>` 或裸路径，模板表 `data/wf-templates.json`）；`project`＝存储 token，`proj`＝项目层名，`grid`＝网格档；`bgtier`＝动作迁移背景档；`recent`＝{项目名:ts} 排序 |
| `motion:backend` · `api` · `api-params` | `motion.js` | 出片后端 `comfy`/`api`（仅对口型可切，动作迁移恒 comfy）；`api`＝中转+模型 `{transitId,model}`；`api-params`＝固定档 `{ratio,resolution,duration}`（同 story video-* 口径） |
| `motion:comfy-takeover` · `seg-takeover` | `motion.js` | 「存后删」全局默认（新段缺省）/ 逐段覆写 `{[segId]:0|1}`（段卡勾选） |
| 其余 motion 键 | `motion.js` | `offgroups`/`wfparams` 按解析后真实路径分桶；`auth`＝「以传入素材为准」；`skeleton`＝骨架模板。`offgroups`/`auth` 模板页同步读写 |

## 工作台 / 任务 / 素材库 / 小游戏
| 键 | 属主源文件 | 用途 |
| --- | --- | --- |
| `manshiguang:studio` | `studio.js` | 工作台 UI 状态 |
| `story:projects`（**无 `manshiguang:` 前缀**） | `story-fs.js` | 项目注册表 `[{token,name,createdAt,lastOpened,mode?}]`，存于下述 IndexedDB store（非 localStorage）；`mode`＝`flow`（一站式，缺省）/`manual`（手动模式），只切界面不动文件 |
| `canvas-api-settings`（无前缀） | `api-profiles-patch.js` | bundle 旧版图片 API 配置兼容键 |
| `ms_video_model` | bundle 内部 | 只读键，勿动 |
| `manshiguang:task-jobs` | `task-jobs.js` | 任务冷数据 |
| `manshiguang:task-jobs:beat` / `:stop` / `:retry` / `:comfy` | `task-jobs.js` | 心跳 / 停止 / 重试 / ComfyUI 会话 |
| `manshiguang:gallery:size` / `gallery:size:<HOST>` | `gallery.js` | 嵌入尺寸（旧全站键保留兼容；HOST 含 workshop） |
| `manshiguang:workshop:cards` / `:size` / `:topic` / `:wf-pins` / `:wf-state` / `:comfy-takeover` | `workshop-data.js`（pins/state/takeover 在 `workshop.js`） | 卡片索引（≤80，淘汰最老 ended；含 `wfSel`+解析后 `workflowPath`）/ 档位 / 上次主题 / 常用置顶（按流）/ 分组+覆写 `{path:{offGroups,seeded,edits}}` 按流全局共享（卡字段＝快照）/ 存后删原件开关 |
| 文件 `data/wf-templates.json` | `canvas/wf-templates.js`＝`__MS_WF_TPL__`（数据·五页共读）· `wf-select.js`＝`__MS_WF_SELECT__`（选择器逻辑·四页只留渲染）· `templates.js`（写） | 模板表 `[{id,name,kind(video·image·text·audio),modes:[{label,path,fields,groups,auth}]}]`；白名单「配了才显示」语义见 wf-templates.js 头注 |
| `manshiguang:voice:cards` / `:size` / `:group` / `:default-text` / `:projects` / `:comfy-takeover` | `voice-card-data.js`（takeover 在 `voices.js`） | 音色卡索引（≤80，字段见 voices.md；comfy 后端键位 `backend/workflowPath/edits/offGroups/offSeeded/auth`）/ 档位 / 上次分组 / 试听文本默认 / 项目登记 ≤40 / 存后删 ComfyUI 原件开关 |
| IDB 库 `manshiguang-voice-refs` / store `blobs` | `voices.js` | 音色参考音频 blob（LS 只存 `{name,rid}`，boot 按 rid 回填；孤儿清扫） |
| IDB 库 `manshiguang-workshop-refs` / store `blobs` | `workshop.js` | 图片工坊参考图/手动素材 blob（LS 只存 `{name,rid}`，boot 按 rid 回填；删槽/卡即删＋孤儿清扫） |
| `manshiguang:game-backview-leaderboard` / `-best` / `-self` | `game.js` | 战绩榜 / 最佳 / 本人 |
| `manshiguang:publish:drafts` / `:accounts` / `:history` / `:size` / `:tab` / `:last-video` | `publish-data.js` | 发布草稿 ≤60（`{title,desc,tags,video,accounts,scheduleDate,publishedAt}`，状态由字段推导）/ 平台账号 ≤30（昵称+上传页，无凭据）/ 去发布流水 ≤200 / 卡片档位 / 上次分区 / 上次选的视频 |
| `manshiguang:stocks:watch` / `:period` / `:sub` / `:view` / `:picks` | `stocks.js` | 自选列表 ≤40（`{sym,name}`，首用预置四指数；行情本身不落地）/ 上次 K 线周期 / 上次副图指标 / 上次子分区（quote/rankIndex/rankHot/rankEtf/picks/news）/ 次日潜力按日归档（近 5 份 `[{date,at,rows,stats}]`，兼容读旧单对象） |
| IDB 同 store → `backview:dir` | `game.js` | 背影外部素材目录 handle |

## FSA 根授权（唯一入口＝设置→常用五张卡）
IndexedDB 库 `manshiguang-canvas-bridge` / store `directoryHandles`（`story-fs.js`、`web-bridge.js` 同库）：

| 键 | 含义 |
| --- | --- |
| `bridge:default` | 画布资产目录（bundle 原生链路） |
| `bridge:root` | 导演台根，token 前缀 `root:`；记录 `{token,name,handle,subdir,createdAt}` |
| `bridge:motion` | 数字人根，token 前缀 `mroot:`；记录字段同上，`subdir`＝塌陷快照 |
| `bridge:workshop` | 图片工坊根，token 前缀 `wroot:`；记录字段同上；消费页 `workshop/`，结果落 `图片工坊/出图/<主题>/<卡id>/` |
| `bridge:voices` | 音色库根，token 前缀 `vroot:`；记录字段同上；消费页 `voices/`，样本落 `音色库/音色/<分组>/<卡id>/` |
| `bridge:mediaPaths` | 三源素材路径映射 |
