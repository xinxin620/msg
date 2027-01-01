# 画布 API 配置体系（canvas/）

> 只写现状；改动史看 `git log -S<标识符>`。键位见 `docs/keys.md`；bundle 只读边界、双 iframe `storage` 同步、fiber 取数、窄窗写覆盖见 `docs/canvas.md`；云雾计价/分组/用量见 `docs/canvas-billing.md`。
> 四域＝图/文/视/音，同域内云雾内置卡 + 若干第三方卡、**同时只启用一个**；云端 Key 不进 URL（只走请求头/体）。

## 四域与 tab

| 文件 | 接管面 | tab 位置 |
| --- | --- | --- |
| `api-profiles-patch.js` | 图片（云雾卡勾选/启用只供节点下拉；出图改写归 `model-patch`） | 「图片API来源设置」（原生项改名） |
| `text-api-patch.js` | 非流式 `chat/completions` | 图片项上方 |
| `video-api-patch.js` | 视频端点及轮询/内容地址 | 图片项下方 |
| `voice-api-patch.js` | `POST */t2a_v2` | 视频项下方 |

- tab 顺序「文本→图片→视频→语音→ComfyUI」靠各补丁每次同步贴回锚点保持双向幂等；与 ComfyUI/用量/SKILL 分区互斥让位。
- 内置云雾卡不可删除、启用时按钮置灰（无「停用接管」入口）；云雾文/视/音卡的 Key 与 Base URL 自填、**不跟随图片 API**（文/图接口分开计费配置）。
- 四域共用同一套卡片 UI 规范（grep `installStyles` 于各补丁），改样式要四域一起对齐。

## Profile 数据形状

- 每域 `{profiles:[…], activeId}`；profile：`id`/`name`/`builtin`/`applyUrl`/`apiKey`/`baseUrl`/域模型名（`imageModel`/`textModel`/`videoModel`/`voiceModel`+`voiceName`）/`modelCatalog`/`selectedModels`/`disabledModels`/拉取态三字段。
- 候选＝`modelCatalog.filter(isXxxModel)`；**勾选≠启用**：`selectedModels` 只是登记，`disabledModels`＝已勾选但未启用（缺省＝全启用，旧数据零迁移）；**启用集＝selected−disabled** 是节点下拉/改写兜底/外部页候选的唯一口径；不变式 `disabled ⊆ selected`（normalize 与拉取裁剪同步）。
- `normalizeProfile` 必须保留 `imageModel`，否则云雾卡刷新即丢框值。

## 模型列表链：拉取→勾选→节点

1. 拉模型必须带 Key（卡内 Key 优先，云雾卡回退 bundle 的 yunwu vendor Key）；无 Key 中文提示且不发请求——不带 token 平台返回的是公开全部模型，非该 Key 可用模型。Base URL 留空回落默认云雾地址、归一化到根。
2. 直连被 CORS 拦→回退 `/__textapi/`（四域同一通道），两条路都失败才报错。
3. 拉到模型只就地刷新勾选列表，不整块重渲染（否则打字中失焦）。
4. 节点下拉候选口径（代码实测，按启用集）：
   - 图片/视频/语音节点侧真正吃的是 inspector 内部 `menu*Models()`＝**只列已启用**（`text-node-model-patch` 同款）；
   - 三个 API 补丁导出的 `menuModels()`（列全部已拉取）目前是**无消费方的死出口**，新代码不要接上它（与「节点只显示已启用」口径冲突）；
   - 视频/语音导出 `selectModel()` 供节点点选时自动补勾选并移出 disabled（选了就启用），保证「显示=实发」；文本 `setModel()`、图片 `setImageModel()` 同款。
5. 新勾选/「全选*」/图片首轮自动勾＝登记未启用（写进 `disabledModels`），行内「启用/禁用」钮与顶部「启用所勾选」才增删 disabled；「清空」两者同清。禁用当前 `xxx*Model` 框命中值时重挑首个启用项、全无则清空（图片空框与集外手输值不碰）。
6. 渲染契约同 `docs/canvas-comfy.md`：行模板与勾选/启用态无关（checkbox 不带 `checked`、行内常驻 toggle 钮），列表只在签名（模型串）变化时重写，状态全由增量 sync 写（同值不写防 observer 永动）；按状态重写整表会吞点击。
7. 外部页（导演台/工坊/音色库）直读 localStorage 同口径：selected 为空→回退全 catalog（兼容）；非空→selected−disabled（全禁用＝空候选，不回退全量）。

## v2 四域信封与合并写入

- 明文 JSON `manshiguang-api-config.json` 固定存 `C:\Users\liliang\msg`（含 API Key，只放本人可控目录）。
- 结构 `{version:2, kind, savedAt, domains:{image,text,video,voice}}`；v1（`state`＝图片态）与裸结构兼容读。
- `collectConfigDomains` 收图片 state + 三补丁内存态（未加载＝缺省该域）；恢复按 `domains[key]` 分发到各补丁 `restoreFrom(state)`（走 `skipStorage` 不回环）。
- 三补丁保存末尾调 `__MS_API_PROFILES_PATCH__.requestConfigWrite()` 联动续写（防抖 500ms，未授权目录静默跳过）。
- **合并保存原则**「没有内容别把已有配置覆盖成空」：写前尽力读旧 `domains`，`seenDomains` 记本浏览器拥有过的域（恢复进来的域、或任一 profile 有 apiKey 即 `markDomainSeen`）；拥有或当前有 Key→覆盖，未拥有且空壳→保留旧文件该域（防没配过的浏览器一点保存就冲掉别处配置）；旧文件读不到/解析失败退化为全量写。
- 联动写前必须 `ensureProfileStateForStorage()` 置 `profileLoaded`，否则写盘前置门直接跳过→文本/视/音改动不落盘。
- 「立即保存」只导出本浏览器配置（跨浏览器＝在有配置的浏览器保存、目标浏览器恢复）；浏览器只回文件夹名，不能伪造绝对路径。

## 接管硬规则

- **opt-in**：第三方没填齐 Key/Base URL/模型名就完全不接管，启用被拦截并中文列出缺项，绝不静默失效；云雾图片框与文/视/音模型留空＝走 bundle 原路逐字节不变。
- 文本节点没有逐节点模型字段，下拉选择写的是全局 `textModel`；`payload.model` 恒为 bundle 默认名、不代表用户选择→改写优先级＝显式 `textModel` > 节点名 > 首个启用项（先查节点名会导致标签显 A、实发默认名）。
- 显示＝实发：节点标签走与实发同一判定的出口（语音 `effectiveModel`），未命中还原原生名，绝不显 catalog 首项。

## 域内协议改写

- 双视频链路：普通生成是 JSON 或 FormData；部分供应商视频走 `stream:true + video_length` 的 `chat/completions`。文本补丁主动放行 SSE，视频补丁只接明确视频字段/模型名的流式请求（宁可漏接管不误伤生图）。请求头统一换 Bearer Key，body 内 `model` 按配置替换；轮询抹掉原 task id 交 bundle 走该网关自家单号。
- 视频接管兜底链：节点原模型已启用→沿用，否则退 `videoModel` 框，第三方再兜首个启用项（云雾不兜底）。
- 语音：云雾 `gemini-*-tts` 不认 MiniMax 协议（直打 `/t2a_v2` 返 503）→按模型名定顺序改写：Gemini `:generateContent` → MiniMax `/t2a_v2`（openlux 按厂商前缀路由）→ OpenAI `/audio/speech`；成功音频统一转 hex 回灌节点认识的 `{data:{audio}}` 结构，全失败才合并报错。
- 语音 Key 回退链：语音卡 → 运行时 store 的云雾 → API profiles → canvas settings → 本补丁注入的 minimax。只读 `canvas-api-settings` 不够：bundle 初始化可能把云雾配置重写成只剩 minimax。
- 云雾图片 opt-in 改写 `rewriteYunwuImage`（属 `model-patch`）：框非空时按家族就地改写（gemini/banana 改 `:generateContent` URL、gpt 改 `/v1/images/generations` body）；跨家族与语音名一律不改、异常返回 null 原样放行。
- 第三方非云雾 vendor 的变通（bundle 内只有 yunwu 一个 vendor，无法新增→Base URL 指第三方 + 拦截改协议）见 `docs/canvas.md`。

## model-patch 图片节点侧坑

- 非云雾：只注入当前 Profile 的启用集（selected−disabled），无启用项显空状态、不回退内置。
- 云雾下拉：隐藏原生 4 预设 + 只列已启用 + 常驻「跟随内置预设映射」回退行；点行＝合成点同家族预设 + 写 `imageModel` 框（与设置页同字段）。隐藏不影响合成点击，但要防误清预设选中态（`suppressPresetClear`）。
- 加隐藏类必须在渲染签名早退之前，否则每轮全局剥类后原生预设闪回可见。
- 云雾改写依赖 bundle 走**裸 `fetch`**：换 bundle 若改用别的 fetch 实现则拦不到→退化为不接管且不报错（升级 bundle 重核点）。
- 云雾 gpt 家族**带参考图**时 bundle 走 `electronAPI.yunwuImageEditRequest` 桌面桥、不经 fetch→那条路改写拦不到（仍按预设映射出图；纯文生图走 fetch 有效）。别宣称接管覆盖全路径。
- 云雾分支绝不能全局 `remove` 注入列表节点：注入本身触发 MutationObserver→重渲染→再删＝自删循环、列表永挂不上；靠签名比对幂等替换即可。

## model-combo-patch（共享「模型名可搜索下拉」）

- 四域「模型名」框升级为手输 + 点选：监听 `focusin` 自动增强匹配到的输入框，无需各补丁改渲染逻辑；各补丁只需导出 `modelChoices(profileId)→{all,selected}`，筛选口径留在补丁内。
- 原生 `select`/`datalist` 弹层由系统绘制、CSS 管不到→自绘全局单例面板（fixed、高 z-index 压过设置弹窗、按视口上下翻转）。
- 打开瞬间筛选词为空→列全部只高亮当前值（否则框里已有值就只显那条、没法浏览挑选）；面板开着时用户敲的字才作筛选；打开即 `input.select()` 让打字替换。
- 提交＝写 `input.value` 后派发 `input` 事件，走宿主补丁已有委托落盘（组件不各写一份保存逻辑）；先 `close()` 再派发，防宿主 input 委托把面板重渲染。宿主异步拉到模型后调 `sync()` 刷候选；宿主整块重渲染换掉输入框则自动收面板。改样式/交互只动这一个文件。

## text-node-model-patch（文本节点下拉）

- 文本 inspector 模型下拉重挂为「已启用文本模型」列表（勾选≠启用，与设置页启用集一致、所见即所启）。
- 生效判定与 `text-api-patch` 改写同一优先级；未接管时标签必须还原原生名——显示一个 catalog 首项＝显示≠实发。
- 重挂触发要四条全：同页 CustomEvent、`storage` 监听该域 key、MutationObserver（新挂面板）、短周期轮询兜底——连线增删不重渲染浮动面板，observer 只监听 addedNodes 会漏。
- 卸载（`resetPanel`）要还原原生标签并清注入节点/类/签名，否则切走配置后残留假列表。

## skill-templates-data（API 侧只记归属）

- 内置 SKILL 模板数据，无 DOM 无副作用，只挂 `window.__MS_SKILL_TEMPLATES_BUILTIN__`；canvas/index、canvas/settings、story/index 三页加载，画布侧由 `text-template-patch.js` 消费。
- 流水线三张（剧本/视觉资产/H3）＝单发适配头 + `liang-skills` 对应 SKILL.md 全文（去 frontmatter）+ 输入槽，由 `_scratch/gen_skill_templates.js` 生成；适配头声明无工具/不跑脚本/输入即已确认，防单次 API 调用被 SKILL 的确认卡与脚本环节带偏。
- skill 更新后重跑生成脚本并提版本号；别手改全文段（重生成会覆盖）。references/ 深读与 scripts/ 校验单次调用拿不到＝已知上限。
- 对口型三张（`lipsync-mv/presenter/standup`）手写：共用壳常量 `LS_*` 一份，分支语法/行文范例各进各的 body（抄自 `liang-minimax-lipsync-prompt` 的 SKILL+grammar/example，skill 改后同步此处并提版本）；motion 页 `skelTemplates()` 按分支放行（迁移＝motion-transfer，否则三张全放行）。
- 内置卡不落盘、不进导出件（导出只导自定义）→ 不存在旧副本复活。模板管理 UI 见 `docs/canvas-settings.md`。
