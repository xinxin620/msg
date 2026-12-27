# 验收清单索引

只写「入口 → 预期现象」，现在时。条目 id 是外部引用锚点，**禁止重编号**；同编号可在多域出现（如 `19` 在 studio/story 各一条），引用时带域名。带「不得/绝不/历史回归」的是真踩过的坑，别顺手删。机制与契约见各 `docs/<域>.md`；键位只在 `docs/keys.md`。

## 按域读
| 你提到 | 读 | 条目 id |
| --- | --- | --- |
| 主站导航 / 三源素材管理 | site.md | 1、1b、2、6 |
| 资产库（独立页 / 嵌入抽屉） | gallery.md | 13-17 |
| 画布核心（生成 / 下载落盘 / 换根通知 / 嵌入素材卡 / SKILL 模板） | canvas-core.md | 3-5、11、11a、11b、12、16、18、18a、18b、21、22、23b、23c |
| 画布 API 配置卡（图/文/视/音 profile · 模型列表 · 改图） | canvas-api.md | 7a2b-7a2d、8、8a、8a1、9、9b、10 |
| 画布设置整页（顶栏分区 / 侧栏记忆 / 五张存储根卡） | canvas-settings.md | 7a、7a3、23a |
| 画布图片·文本节点浮卡 + 存储迁移 | canvas-cards.md | 8b、8b1、8b2、8c、18c |
| 画布视频 / 语音节点与浮卡 | canvas-videoaudio.md | 18d、18e、18e2、18f |
| ComfyUI（池 / 节点卡 / 参数面板） | canvas-comfy.md | 7b、7b2-7b5、19i |
| 用量统计与云雾计价 | canvas-usage.md | 7a2e、7a2f |
| 工作台外壳 / 目录授权 / 任务队列 | studio.md | 19、20、23、19m、19g、19l |
| 股票分析（自选 / K线 / AI 解读） | stocks.md | S1-S8 |
| 数字人动作迁移分组 | motion.md | M1-M5 |
| 图片工坊（卡片出图 / 参考图 / 落盘 / 素材预览） | workshop.md | W1-W10 |
| 音色库（音色卡 / 试听 / 落盘） | voices.md | V1-V10 |
| 导演台入口 / 项目卡 / 剧集树 | story-desk.md | 19、19a |
| 导演台存储根模型 | story-root.md | 19a0、19a0b、19a0c |
| 导演台生成卡（资产 / 分镜模式 / 参考图过滤） | story-generate.md | 19c、19d、19e、19g、19h |
| 导演台 03 出片 / 定稿 / 音色 / 禁用态 | story-video.md | 19f、19j-19n |
| 看背影识人 | game.md | 24-31 |
| 视频发布（备稿 / 草稿 / 历史 / 日历 / 账号） | publish.md | P1-P10 |
| 其他 | misc.md | 7 |

## 已移除（不再验收）
- 主站「数据管理」tab——在线编辑四份 JSON + 海报上传面板整页移除。改数据直接编辑 `data/*.json`；真实海报＝放图进 `uploads/posters/`（或 `__media_upload?dir=posters`）并在 `data/anime.json` 成对写 `image`/`imageRoot`。
- 工作台「设定与出图」`type:"soon"` 占位工作区——已删；「音色库」已转 frame（见 `19`、voices.md），`soon` 机制保留无现役使用者。
- tasks「导出」占位 tab——已砍不再回来；「队列」是接登记层的真视图（见 `19g`）。
- tasks「汇总」视图（项目扫描/产物弹层）与「任务与成片」名——整删，页面只剩队列更名「任务队列」；素材浏览归 media/ 独立页（主站 #media 与工作台「素材管理」共用，见 site.md `1b`、studio.md `19m`）。`19f` 编号作废。
- 工作台左下角根授权 chip 与 `request-root-directory` 顶层代理——根授权唯一入口＝设置→常用五张存储卡，同源 iframe 在手势链内直调 `pickRootDirectory(domain)`（见 `19a0c`、`21`、`22`）。

## 验证口径
媒体下载落盘（`11`/`11a`/`11b`）、资产抽屉联动（`18`/`18a`/`18b`）、工作台内画布（`23`）历史上仅在 OPFS 或 headless Chrome 跑通，**Windows 原生授权目录未人工点击验收**——按此口径报告，不得记为已人工验证。所引 `_scratch/*.test.js` 冒烟脚本不入库（`.gitignore`），丢了按条目口径重写。
