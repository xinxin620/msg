# 云雾计价与用量统计（canvas/）

> 只写现状；改动史看 `git log -S<标识符>`。键位见 `docs/keys.md`；四域配置见 `docs/canvas-api.md`；共同契约见 `docs/canvas.md`。属主文件：`canvas/yunwu-pricing.js`、`canvas/usage-meter-patch.js`。
> **价目数值不落文档**：数据属主是代码（`IMG` 表 / `DEFAULT_PRICES` / `DEFAULT_SPECS`），本文只记口径、坑与更新流程。

## 为什么单独收口一个文件

- 云雾一个模型对应多条供应线路＝「计价分组」，分组价＝牌价(美元)×分组倍率×6.7（写死汇率折元），同模型跨组差近 10 倍。画布用量估算与导演台模型下拉必须同一口径，抄两份必漂移（Grsai 表已吃过「改两处同改」的亏）→ 唯一实现挂 `window.__MS_YUNWU__`，形态仿 `comfy-pool.js`。
- 四页共用：canvas/index、canvas/settings、story/index、motion/index；须载在 usage-meter-patch / story-img **之前**。缺模块＝云雾价目整段缺席、模型显裸名，不猜价。
- 对云雾的请求不带分组参数（bundle 只发 Authorization），实际分组由服务端按 Key 定→**「计价分组」是估算口径不是路由器**，UI 提示原文要写明，绝不假装能选路。

## 计价口径

- 牌价只是倍率作用的美元基准，云雾从不按牌价扣费。估算两档：`auto`＝已开通组里最低倍率组（≈实付下限）；显式组＝按该组。
- bundle 写死的 `PRESET` 实测价（≈实付）只在 auto 档覆盖。
- 宁缺毋滥：高档加价倍率逐模型不同（×1.5~×5.06，有的 1K/2K 同价），只抄云雾卡片「分组价格」表点名抄，**绝不套公式推算**；描述未点名的组不显。
- `res(model,group)`：auto＝跨组并集（回答「这模型最多支持几K」）；显式组＝只显该组点名的档。
- 模型×分组是接口 `enable_groups` 的真对应：`supports(model,group)` 为 false 时 `unit`/`res`/`priceGroup` 一律随回落最低组，调用方在组名后加「·不支持所选组」（绝不让回落价顶着所选组名冒充）；`priceGroup` 对无可用分组的模型返回空串（不顶着组名显一个没价的组）。

## 分组体系（三键数据流）

- 三键职责（键名见 `docs/keys.md`）：KEYED＝该 Key 开通的分组（**硬上限**）、MINE＝手动收窄子集、GROUP＝计价档（`auto`/组名）。
- KEYED 识别 `refreshKeyGroups` 两级来源，优先级 billing > detect > all：
  1. **billing 精确**＝`GET {base}/v1/dashboard/billing/subscription`（带 Key，可回退本机转发）返回体 `group` 逗号串＝令牌真实开通组，`billingGroups` 只过滤出价目表认识的图片组；
  2. **detect 兜底**（接口失败/无 Key）＝用拉到的模型反推：某组一个模型都没出现才判没开通，出现一个即保留——**宁多留不误删**（共享同一模型集的组接口分不出，同簇一起留）。
  - 结果存 `{groups,src}`，变了才广播。
- MINE 只能在 KEYED 范围内收窄、只减不增；勾满范围自动清键（视同不收窄）；空数组＝显式全不勾。
- 未开通组不进下拉、不参与 auto 档估算；模型一条已开通组都不沾→`unit` null→整行不进价目表（连 bundle 预设价也一并剔除）→显裸名。
- 同步：同页 `manshiguang:yunwu-group` 广播，跨标签 `storage` 监听三键；分组值不缓存、每次渲染现读。

## 节流与时序坑

- `refreshKeyGroups` 要在每次渲染尾部都调，**不能只放「首次加载」分支**：老用户 `profileState` 已被 `ensureProfileStateForStorage` 先设好，首分支永不执行→billing 一次都不发。
- 防「每轮渲染重发请求」两道门：已有 billing 结果不重查；`keyGroupsRuntime.attempted` 记 base+key 签名。
- billing 结果只属于查询时的 Key→改 Key/Base URL 必走 `scheduleKeyGroups` 防抖重查，不复用旧结果。
- 无 Key 时只用缓存 `modelCatalog` 反推顶上；「恢复自动」且现状仅 detect 时顺带重试一次 billing。
- `<details>` 展开面板的 toggle 事件不冒泡→开合状态只能按 click 预判 `!details.open` 记进模块变量，否则分区重渲染面板就收起。

## 价目更新流程

- 重抓：`canvas/tools/yw_pricing_gen.py`（抓云雾公开定价接口，无鉴权；筛选口径＝脚本头注释）→ `--write` 就地重生成 `canvas/yunwu-pricing.js` 的 `IMG` 块。
- 机械字段（模型/牌价/分组归属）脚本自动；`gres`（逐组支持分辨率）是从卡片正文手抄的→脚本按模型名原样保留，**新模型留空人工补**，绝不按公式推。
- 云雾改价或汇率波动都要重抓；校验手段见脚本头注释与 `_scratch/yw_smoke.js`。

## 用量统计

- **加载位序硬约束：排在所有 API 补丁之前**——坐 fetch 包装链最内层，后续补丁的 `innerFetch`/`originalFetch` 都链回本包装，计到的才是改写后的最终 URL+body（`model-patch` 重建请求用的 `originalFetch` 同样捕获自这里，一并计数）。
- 只记计费端点：图片 generations/edits 与 draw 类、Grsai 原生 `/v1/api/generate`（`/v1/api/result` 是 GET 轮询天然不计）、Gemini `:generateContent`（名含 tts→语音，否则图片）、视频生成端点、`/t2a_v2`、`/v1/audio/speech`。
- `chat/completions` 只在 body 含 `video_length` 时计视频；模型名像图片/视频/embedding 的不计（防误计链路复用该端点）。
- 一律不计：GET、非 POST、视频任务轮询、`/v1/models` 拉列表、上传；`/__textapi/proxy?url=` 要先解出真地址再判定。
- 计数 key＝`域|host|模型`（host 参与：同一模型不同平台单价不同）；body 里拿不到模型名记「(未知模型)」仍计次数。
- 用量按日存、留 90 天、按真实日期过滤（今天没数据就不显昨天的）；全程 try/catch，计数异常绝不影响请求本身。

## 单价与规格快照

- 上游 `/v1/models` 不返回价格→价目表是本地维护的控制台截图快照（数值属主是代码，本档不抄）。story 域 Grsai 价目是同源副本，**改价两处都要改**；云雾行按当前计价档由价目模块实时注入，手动编辑的云雾行会被重算覆盖。
- 命中口径＝host 关键字 + 模型名最长包含（长名优先于其前缀短名），命中不到显「—」不猜价。
- 控制台「维护中」状态一律不抄录：上游拿不到、提供商随时会改，本地快照只会误导。
- 匹配前模型名过 `specKey()` 归一（`-c1`→`-cl`：Grsai 目录用数字 1、人工抄本写成小写 l，不归一则这批行永远匹配不上）。
- 节点下拉的单价/规格后缀**只加列表项、绝不加触发器 span**：触发器靠 `textContent===模型名` 比对选中态，加后缀会破「显示=实发」判定。
- 分辨率序表含 `512`，比较兜底必须用 `??`——0 是 falsy，`||` 会把 512 甩到排序末尾。
- 金额显示：单价 round3（3 位小数）；估算合计最多 3 位且去尾零（不用 `toFixed`，免把 12.5 补成 12.500）。
- 用量分区 tab 必须自带 MutationObserver 主动挂载：只靠 `activate()` 里 mount 是鸡生蛋——tab 不在 DOM 里就没人能点它。
