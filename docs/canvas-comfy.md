# ComfyUI（画布侧）

> 属主：`canvas/comfy-pool.js`、`comfy-patch.js`、`comfy-workflow.js`、`comfy-node-patch.js`。域主见 `docs/canvas.md`；键位见 `docs/keys.md`；验收见 `docs/accept/canvas-comfy.md`。
> 多后端选机/解析唯一落点＝`comfy-pool.js`（AGENTS.md 硬边界）。只写契约与坑，函数清单 grep `__MS_COMFY_POOL__`/`__MS_COMFY_WORKFLOW__`。

- **`comfy-pool.js`（选机唯一落点）**：可 Node `require`，五页共用（画布/剧情/数字人/工坊/音色库）。导出 `readComfyState`（v2→v3 迁移）、`activeProfile`（唯一兜底口径）、`poolMembers`、`pickTarget`、`inflight/acquire/release`、`TIMEOUTS`（画布 45min/剧情 20min）、`publish()`（`__MS_COMFY__` 超集 + `pool`）。
  `pickTarget`＝`/queue` 探测 TTL 2s+单飞、`load+inflight` 升序、失败冷却 30s、`lockDecision` 链锁防同页双派同机。消费方一律 `const POOL = () => window.__MS_COMFY_POOL__ || null`，取不到退各自旧解析。
  钉定忠实：override 不可达直接中文报错不换机。自动分配换机重试一次，触发＝连接级失败（`looksUnreachable`）或文件不在该机（`looksMissingWorkflow`，读盘 404 打 `workflowMissing`）。
  超时不算触发（重试＝重复出图）。后者根因：勾选挂 active 卡、派机按池可不同台。缺文件不冷却；池内派空回落 active 那台（池外也认）。选机统一 `story-img.withComfyTarget(backend, run, {onNotice})`，画布节点 2 次循环同口径。池内各机并行、单机队列串行；
  跨 iframe 各 realm 不共享 inflight，同刻撞同一台只损并行度不破正确性。冒烟 `_scratch/comfy_*_smoke.js`。
- **`comfy-patch.js`（多卡 UI）**：内置 local/cloud + 可增删 `cloud-*` +「加入任务池」勾选（`poolIds`）；`activeId`＝当前配置只管勾选/展示。请求走 `/__comfy/`，云端密钥 `X-MS-Comfy-Key` 转上游 Bearer。删 `cloud-*` 清 `poolIds`/缓存、active 回落 local；内置两 id 永存。本机 ComfyUI 0.43 无 `validate_only`，`/prompt` 即真跑→只显式点击才发；
  `analyze()` 判含虚拟节点/旧版未命名 widget/缺定义子图即不可转，禁用提交不假装成功。解析/URL 校验全走 POOL（`normalizeComfyUrl` 等）。
- **`comfy-workflow.js`（编辑→API）**：`analyze()→{ok,blockers}`、`convert()`、`editableFields()`、`applyEdits()`、`collectOutputs()`；`analyze`/`convert` 开头各 `flatten()`。基准＝官方 `graphToPrompt` 对账。
  `flatten()`：UUID 实例节点替换为 `definitions.subgraphs[]` 内部节点并重写连线——内部 `links` 是对象 `{id,origin_id,...}`、外层是元组，统一 `normLink`；内部 link id 与外层重号→全部重发 id（全局 max 递增、按实例/内部节点 id 升序→结果确定，故重存增删后旧 comfyParams 指向合成 id 的覆盖静默失效）；实例输入槽按 **name** 对下标、扇出全部消费者；静音(2) 丢弃、旁路(4) 按类型穿透、passthrough、嵌套递归；
  接线先全记录最后统一生成（deferred，否则旁路 feeds 未收齐丢边）。`collectOutputs()` 返 images/videos/audios/texts，媒体不按 history 键名分类（0.45+ mp4 放 `outputs.images`、VHS 动图放 `outputs.gifs`）→收集五键后按 `filename` 扩展名 + `video/audio:true` 判 `__kind` 跨键去重。
  双格式：第三方「导出 (API)」格式顶层 `{节点id:{class_type,inputs}}`，`isApiFormat()` 命中→`analyze` 直接 ok、`convert` 深拷贝透传（防自愈改到缓存原文）。

## ComfyUI：节点交互

- **建节点必须 `type:"canvasNode"`**：bundle 只注册 `gw={canvasNode:sw}`，`type:"custom"` 落 React Flow fallback、不渲染 `.canvas-node__handle` 永远连不上；handle 只被展开态 `!R` 门控与 category 无关→`category:"comfy"` 不在枚举也出 handle；旧 custom 节点由 `migrateLegacyComfyNodes()` 升级。建完调 `measureNode`（共同契约）。
- **后端下拉**（`data-crow="backend"`）：默认「自动分配」＝`POOL().pickTarget`，可钉任一台（含池外卡）。`comfyBackendId` 由下拉独占（空＝自动），成功只写 `comfyLastBackendId`/`comfyLastBackendName` 回显。把成功 target 写回 `comfyBackendId`＝跑一次静默钉死不再摊派，勿回归。`startRun` 拆 wrapper + `runOnTarget`，上传/提交/轮询全程钉同一 target。
- **工作流下拉**：只列启用配置里已勾选**且启用**的（绑 `selectedWorkflows`），严格按勾选过滤，绝不给已选路径留位；已绑 `comfyWorkflowPath` 不受显隐影响（标红、`startRun` 按它读盘不查勾选，绝不清绑定）。`checkedPathsOf`/`selectedWorkflowsOf` 不按 baseUrl 过滤。
  - **虚拟模板分节**（`canvasTplModes`→`__MS_WF_SELECT__.buildItems({kind:"all"})`，画布节点＝列全部模板＋每项类型角标 图/文/音/视频）：选模板项＝写 `comfyWfSel` token＋解析后真实 path（offGroups/pins/参数全按真实 path，裸工作流 token 空）；面板 `filterFields` 收窄白名单＋def 换基线，提交 `runOnTarget` def 垫底（节点值>def>文件原值）。模板不必勾选，按 path 读盘即通；开菜单强刷 `loadWfTpls(true)`。
  - 分组/auth 也吃模板：`mode.groups` 非空＝胶囊只显白名单组，有效关组＝`effectiveOff`（白名单∩节点记录、未勾组回落文件 seed，面板与提交同口径）；选入模板即按 def 播种 `comfyOffGroups` 并写 `comfyCanvasAuthoritative`（`pickWorkflow`），之后节点上改＝覆写。
  - **勾选≠启用**：新勾选/「全选」写入 `enabled=false`（仅登记，校验照做），点行上「启用/禁用」钮或顶部「启用所勾选」批量置 `enabled=true` 才生效。未启用项被 `selectedWorkflowsOf`/`checkedPathsOf` 剔出（各页下拉不显、不逐个读取），但记录保留（再启用免重勾+校验）。`checkedEntriesOf`＝含未启用原样（仅 `migrate` 用）；取消勾选仍＝删记录。缺 `enabled` 旧条目视为已启用。
  - **列表渲染契约**：行模板与勾选/启用/校验态无关，只在签名（index+path+size+modified）变化时重写，状态一律 `syncWorkflowChecks` 增量写（同值不写，防 observer 永动）。按状态重写整表＝异步校验落点踩掉 mousedown/mouseup 同节点前提，click 被吞（症状「勾一个后点不动第二个」），勿回归。点勾选框走原生 change、点行其余处 capture click preventDefault+`toggleWorkflow`，两路同效。
- **参数面板**：`convert()`+`editableFields()`+`ensureObjectInfo` 现算标量，扁平列表 + 手动置顶。combo 判定兼容 `[选项数组,{...}]` 与 `["COMBO",{options:[...]}]`（只认 `Array.isArray(spec[1])` 会把 ResolutionSelector 的 aspect_ratio 误判 text）。
  常用参数按节点各存 `node.data.comfyPinnedParams`（`["wfNodeId:key"]`），全局默认仅节点从没置顶时继承；「以本节点为准」＝`publishPinsFromNode` 只写全局默认；置顶排序 ◀/▶；控件外层用 `div` 不用 `label`（label 把点文字转发给内部首 button，「点哪都在置顶」）。
  危险参数硬上限 `PARAM_CAPS`+`capParamValue`：批量≤16/步数≤50/CFG≤10/降噪≤1（commit 与合并两处钉死），`capMax()` 取 object_info 与硬上限较小值。值按节点存 `node.data.comfyParams`，`startRun` 在提示词 edits 之前并入同一 `applyEdits`（键互斥）。
  卡片提示词写入字段＝key 命中 `POSITIVE_RE` 或 classType 命中 `TEXT_INPUT_CLASS_RE`（PrimitiveString 的 key 是通用 `value`，只按 key 正则永远写不进），`expression` 排除，参数面板排除条件与此一致。
- **分组开关（复刻 rgthree）**：`convert(workflow,{offGroups,types})` 整组排除命中组；画布开关唯一权威。只救「整组旁路」（「启用」组内除静音外全 mode=4），组内混启用＝单点旁路尊重不救活（`isBypassed`+`allBypassedGroups`）。归属＝节点中心落在 `group.bounding`；被关节点被下游引用→`resolve` 经 `nodeKept` 返 null→连线作废退回 widget，绝不留 `["被关id",0]` 悬空。
  按节点存 `node.data.comfyOffGroups`，选流时 `seedOffGroups(workflow)` 播种（全部非静音成员 mode=4 才判关）。
- **「以画布连线为准」**（`node.data.comfyCanvasAuthoritative` 默认开）：把第三方脏媒体/模板配平到真实连线。媒体 autogrow 族交 `resizeAutogrowSlots`、普通加载节点交 `balanceLoaders`（两路互斥）；被删加载节点喂 `input.required` 槽（`slotIsRequired`）则保留 + 告警。文本只写「用户指令」自由字段，绝不覆盖系统/角色槽（`isSystemTextField` 命中 `SYSTEM_SLOT_RE`）；
  画布没填时清专用文本节点（`TEMPLATE_TEXT_CLASS_RE`），绝不动 CLIPTextEncode 默认 prompt。
- **提交预检**：`isFrontendOnly(type,types)` IGNORED 名单本机 object_info 查得到则不当前端节点跳过（`ShowText|pysssss`/`Display Int (rgthree)` 实为 `output_node=true`）；`isUnwiredUnknown` 剔除无连线且不在 object_info 的第三方注释卡。
  无输出预检 `hasOutputNode` 加类名兜底 `OUTPUT_NAME_RE`（save/combine/preview/show/display/export，`VHS_VideoCombine` 等不标 output_node），抛中文「没有任何输出节点」+`sinkClasses` 点名末端。缺节点预检 `missingClasses` 列 object_info 查不到的 class_type，先 `objectInfoCache.delete(url)` 重拉防误拦；
  `describeSubmitError` 兼容 details 对象/字符串两版，对 `missing_node_type` 读 `error.extra_info.class_type` 兜底。combo 自愈 `sanitizeComboValues` 拿 object_info 核对字符串 combo（第三方常存 `qwen_image/x.safetensors`→`Value not in list`），去目录前缀唯一匹配就改写 + toast。
- **媒体渲染** `syncNodeMedia()`：150ms tick 按 `results[activeResultIndex]` 往 `.canvas-node__body` 注入 `.ms-comfy-media`（`<img>`/`<video controls nodrag>`/文本 `<div>`，签名比对防重建）；先 `normalizeResultKind()` 按 `fileName` 纠正 kind（旧把 mp4 存 `kind:"image"` 显空白）；
  只改 kind 绝不重建 viewUrl（含随机 rand，重建→视频反复重载播不动）。`applyFrameRatio` 按真实宽高比撑框：读 naturalWidth·videoWidth→写 `node.data.comfyFrameRatio`（持久化自愈）+设 `node.style.width/height`→延迟 220ms 补 `measureNode`；幂等守卫「比例同且已撑框则跳过」防死循环。非图片结果 `clearFrameRatio` 复位。
  多结果右上角 `N/M` 徽章 `<button nodrag nopan>` 循环 `activeResultIndex`。
- **上游连线真作用**：文本节点读 `promptText/text/prompt/results[].textContent`；音频读配音文稿 `promptText`（文稿进提示词，音频另走二进制注入）。注入 `injectUpstreamMedia` 按 `MEDIA_LOADERS` 写进 `LoadImage`/`LoadImageGoohai`→image、`LoadAudio`→audio、`VHS_LoadVideo`→video、`LoadVideo`→file，同类多张按连入顺序。
  素材包 `DT_MediaLoader`（`media_state` 一个 JSON 塞多张，`DT_MediaSplitter` 拆 image_1..9）不在表、单独识别（`parseMediaState`/`writeMediaState`，上限 image9/audio3/video3）：先算还能塞几个再上传，溢出告警不白传。
  autogrow 族（H3，展平键 `ref_images.ref_image_N`）先 `resizeAutogrowSlots()` 配平槽（补槽键名必带前缀 `${fam.family}.${fam.base}_${i}`，否则 H3 收不到）。上传端点只有 `POST /__comfy/upload/image`（字段名 `image`，靠扩展名区分）；`/__comfy/image`、`/__comfy/upload/audio`、`/upload/video` 全 405。
  `fetchMediaBlob`：data:/http(s) 直接 fetch，盘符/file:// 经 `electronAPI.readLocalMediaDataUrl` 转 data:（漏了会静默跳过→工作流用旧图名报 Invalid image file）。提交前 `fillRequiredSocketless` 补 required+socketless 控件。
- 卡片自动 `showCard` 受「载入基线 + `isTrusted`」门控：刷新恢复的最后选中节点记基线永不自动弹卡，React Flow 初始化派发合成 pointerdown（`isTrusted=false`）不能拿它解锁；用户主动点节点不受门控。勾选变化靠事件 comfy-changed + `menuSignature()` 刷新。