# 设置整页（canvas/settings.html）

> 只写现状；改动史看 `git log -S<标识符>`。键位见 `docs/keys.md`；存储根模型与根卡的授权流程/卡内容属主是 `docs/story.md`「存储根模型」，本文只记设置页侧的注入与锚点约定；bundle 只读边界、双 iframe 同步见 `docs/canvas.md`。
> 构成：`settings.html`（精简脚本清单 + 版本守卫）+ `settings-page-patch.js`（整页化 + 顶栏分区 + 根卡注入）+ `settings-skill-patch.js`（SKILL 模板分区）。原则：纯 CSS + 程序化打开 bundle 弹窗，不改只读 bundle、不删其 DOM 结构。

## settings.html 脚本清单

- 清单**镜像自 `index.html` 但精简**：只留 bundle + `web-bridge` + `branding` + API 类补丁 + `comfy-workflow` + `model-patch` + skill 两块 + `settings-page-patch`；刻意不载 `storage-migration`（防重载抖动）、`gallery-patch`（防加入素材广播通道）、全部节点/检视器/小地图补丁（本页不画节点，省掉双份 150ms 轮询）。
- 相对加载顺序必须与 index 一致（`model-patch` 早于 text/video/voice，fetch 劫持链依赖；`settings-page-patch` 最后）。
- **升级 bundle 或增删画布 API 补丁时同步核对本清单与 `index.html`**——漂移的表现＝设置页少/多一个 tab。经核实没有任何被加载补丁在启动时调用被跳过补丁的全局，精简安全。
- 与画布**同源共享同一份配置，不另存一份**（顶栏 hint 原文即此口径）；自带版本守卫，与 `index.html` 的守卫各自独立、互不触发重定向。

## 整页化（settings-page-patch）

- `ensureOpen()` 优先 store API `toggleSettings(true)`（与当前视图无关，home 视图也能开），回退点齿轮按钮。
- 纯 CSS（`html.ms-settings-page` 作用域）把 `.settings-overlay` 改成不透明全屏舞台：顺带盖住标题栏/侧栏/画布，无需逐条隐藏 chrome；`.settings-modal` 全幅贴合铺满顶栏以下（去圆角/边框/阴影——居中卡片方案已否「看起来像画布弹框」）。
- overlay 设 `pointer-events:none`、modal 再 `auto`＝杜绝「点空白关闭」；隐藏 `.close-btn` 与 `.settings-modal__footer`（底部按钮 onClick 就是关弹窗，留着＝误关出口）。本 bundle 无 Escape 关弹窗。
- `isSettingsOpen` 不在 bundle persist 的 `partialize` 白名单内→在设置页打开弹窗不写盘、不会让画布那边自动弹窗（安全边界，换 bundle 须重核）。
- 顶部条 `#ms-settings-page-bar` 挂 `document.body`（React 不接管）＝「应用到画布」+ 兜底「重新打开设置」+「返回」+ 分区胶囊 `TOP_TABS`。
- **sync 与 observer 不成回环**：`sync()` 只加类/建顶部条/缺弹窗才 `ensureOpen()`；同值不写 `textContent`——即使同值的赋值也会替换文本节点，会让挂在 body 上的 MutationObserver 永动（sync→改DOM→observer→sync）。
- 入站 `message`：`{source:"manshiguang-studio",type:"focus-section"}`（工作台 story 徽标跳转）→ 记 `pendingFocus`，交 `sync()`（observer + 800ms 轮询）持续重试到补丁 `open(true)` 成功；重试必须节流（open 失败会写状态改 DOM，不节流与 observer 成热循环）；用户切走顶栏分区即作废。定位失败不报错，只做不了滚动。

## 顶栏分区与侧栏记忆

- `TOP_TABS`＝「API设置 / 常用 / SKILL 模板」，是分区切换器：`trimSections` 按 `topTab` 裁剪侧栏——api 分区按 label 精确匹配隐藏「常规设置/快捷键设置」与 `#ms-skill-tab-btn`；general 分区反过来只显示两项原生 React 区（补丁注入的 tab 全隐）；skill 分区只留注入项并点它一次。
- 顶栏切分区靠广播 CustomEvent 让位（`yieldOtherViews`），因为侧栏项只是 `hidden`、点不到，走不了各补丁「点到别项就 deactivate」那条路。
- 记忆：一个 JSON 记 `{顶栏分区id: 侧栏项, top: 顶栏}`；注入项记 DOM id、原生项无 id 记 label；注入的 API tab 与根卡也各自记。
- 恢复链：`pickVisibleTarget`＝记忆项 → 记忆失效/无记录落该分区**第一个可见项**（不再保留 bundle 自带默认项）→ `tryRestoreClick` 合成点击。
- `restoreSection` 匹配按 label 归一（去空白）+ 包含兜底：原生项 label 会被别的补丁改名（「API 来源设置」→「图片API来源设置」），旧记忆须仍能命中；特例——旧值归一后等于「API来源设置」时只认图片 API，别落到文本/视频/语音项。
- `tryRestoreClick` 双闸门防 observer 成环：同一目标 1.2s 内只点一次（React 未接管时点了不会出 `is-active`，既不能成环也不能就此放弃，超时允许重试）；每分区上限 6 次（侧栏项几秒内仍无 `is-active`＝补丁没接管，别无限重试造成整页重渲染抖动）。
- **记忆只认真人点击**：`event.isTrusted` 为假（本页自动恢复的合成点击）不写记忆——否则「记忆项还没挂出来 → 暂点第一个」会把用户上次选择冲掉；真人点击则把该分区的重试计数清零。
- 点原生项的**同步收口**（本域最大竞态）：各补丁自己的「点到非自身 nav 项就 deactivate」在可信点击路径实测**不触发**（active 态残留→其 sync 每帧把视图/高亮加回来，表现＝点图片内容还是文本、双高亮、切换发黏）。修法＝本页自己的 capture 监听里**同步**逐个调各补丁 `close()`（deactivate 幂等 null-safe，某补丁收口失败不影响其余），再清同排 `is-active` 并给被点项补上（React 的 activeSection 没变不会重渲染，高亮只能本页补）。
- 收口必须写在 capture 监听**同步段**：若延到 `setTimeout(0)`（宏任务），MutationObserver 回调是微任务会抢在前面跑→见「无任何 is-active」→误触恢复点击把旧记忆项再激活→宏任务才补高亮，即双高亮/内容不跟手的根因。本监听注册在各补丁之后，同帧跑到时 deactivate 已清完类。

## 存储根卡 ×4（注入侧）

- 唯一授权入口＝设置→常用五张卡（画布 `bridge:default` / 导演台 / 数字人 / 图片工坊 / 音色库根）。**根授权流程、卡内内容、对账与免弹框新建见 `docs/story.md`**；本节只记设置页注入约定。
- 画布那张卡是 bundle 原生 React 卡：**只读回显**，不注入按钮不注子节点（往 React 节点 `appendChild` 会被协调打乱）。显示层改名与授权徽标都靠 `data-*` + CSS `::before`/`::after`（`content:attr(...)`），只 `setAttribute` 不改 `textContent`。
- 为什么不能改 `textContent`：`api-profiles-patch` 按 `.vendor-name` 原文匹配来装饰该卡；且 `canvas/index.html` 不载本补丁，画布内标题须原样。只 `setAttribute`、observer 只听 `childList`，故不成环；React 重渲染后补回是幂等的。
- **卡链定序**：画布卡 → 导演台 → 数字人 → 图片工坊 → 音色库 → API配置存储卡。锚点约定＝`settings-page-patch` 锚画布卡依次串根卡；`api-profiles-patch` 的 `ensureApiStorageCard` 锚**最后一张** `.ms-roots-card`（无根卡时回落画布卡后＝画布页零变化）。违反定序的后果见下节。
- 根卡复用 bundle 原生卡内结构与样式类、与画布卡逐元素对齐；React 每帧复位，注入顺序幂等；徽标三态（灰/绿/琥珀）。画布卡徽标首次读态没回来前不渲染免得闪「未授权」（读态节流、同一时刻只跑一次）。
- `pickRootHandle`/`saveRootHandle` 拆分＝picker 只弹框不写库，确认后才落库+通知顶层 chip（合并成一步会让「取消」也留记录）。
- `startIn`＝当前根句柄，须在任何 `await` 前同步取好（picker 得是手势链首个 await）→ 弹框开在当前根内。各 picker 各记自己的上次句柄：不传 `startIn` 时 Chromium 全局共享「上次位置」，多张存储卡会互相串门。
- 换根守卫：新目录落在**当前根外**（多半误选）→ 先 `confirm` 说明后果，取消＝旧根不动；根内或根本身→放行。`isWithinRoot` 只能自根向下 BFS 用 `isSameEntry` 比对（FSA 拿不到绝对路径），限深+条目预算，超预算按「不在根内」保守处理（宁可多问一次）。
- 「查看目录」不走 `server.py` 的 `__open_folder`：根目录拿不到绝对路径、也不在其白名单内→改为读根句柄 entries（限量）后派发 `directory-inspected` 事件，复用 `api-profiles-patch` 的目录查看弹层（`detail.title` 可覆盖）；`settings.html` 因此新引 `story-fs`（同 URL 命中缓存）。
- 句柄不是有效目录对象／授权失效，都提示引导重新选择根目录，不把 `TypeError` 抛给用户。

## churn 互踢（注入锚点的代价）

- 两个补丁都把卡插画布卡 `afterend`→每帧互踢重挂（实测 120 次/秒）→真鼠标 mousedown 落旧节点、mouseup 落新节点，click/hover 全灭。定序＝画布卡→导演台→数字人→图片工坊→音色库→API配置卡，两边各锚各的（见上节）。
- `.click()` 合成事件绕过命中测试会掩盖重挂，桩测「通过」纯属误导；验证点击类交互须埋 MutationObserver churn 探针或用可信输入（另见 `docs/conventions.md`）。
- 同类边界：往 React 原生卡注子节点会被协调打乱，只能 `data-*` + CSS 伪元素（根卡是本页自建 div，不受此限）。

## 侧栏溢出与 hidden

- bundle 的 `.settings-sidebar` 是定高 flex 列且自身不滚→注入的 tab 越加越多会把内容顶出可视区。
- 修法（**两处 CSS 同存**：`index.html` 与 `settings.html` 各写一份）：侧栏 `min-height:0` + `overflow-y:auto` + `overscroll-behavior:contain` + 细滚动条；`__nav` 与 `__author` 都 `flex:0 0 auto`、`overflow:visible`，作者区 `margin-top:auto` 贴底。两页不共享样式表，**改一处必须改两处**。
- 原生 CSS 给 `__item` 设了 `display:flex`，会盖掉 `hidden` 属性→必须显式 `[hidden]{display:none!important}`，否则分区裁剪静默失效。
- 布局列宽固定 + 窄窗（≤900px）转单列、侧栏改贴底分隔线、顶栏 hint 隐藏（`.ms-sp-hint` 平时 `nowrap`+省略号）。

## 独立标签页降级

- 嵌入态（`window.self !== window.top`）「应用到画布」向父窗口 postMessage→外壳重载画布 iframe，按钮闪「已通知画布重载」。
- 独立标签页打开设置时**不伪造同步**：只提示「设置已保存，请手动刷新画布标签页」；「返回」按钮永远隐藏（只有外壳推进来来源标签才显示）。「重新打开设置」仅在弹窗确实不在时出现。
- 外壳「返回」：发 `settings-back` → 外壳切回进入设置前的工作区；建栏即 `settings-hello` 主动索取当前来源，后续变更由外壳推。
- 跨 iframe 的配置实时同步靠各补丁的 `storage` 监听（见 `docs/canvas.md` 共同契约），「应用到画布」重载与之互为兜底。
