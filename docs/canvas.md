# 画布（canvas/）

> 域记忆：机制/契约/坑，只写现状；改动史看 `git log -S<标识符>`。按需切片读，别整读。
> 子文档索引：API 配置体系 `docs/canvas-api.md` · 云雾计价与用量 `docs/canvas-billing.md` · 设置整页 `docs/canvas-settings.md` · ComfyUI `docs/canvas-comfy.md` · 节点与 inspector `docs/canvas-nodes.md`。键位见 `docs/keys.md`（唯一表）；验收见 `docs/accept/canvas*.md`。
> 来源「简单画布 Setup 0.0.1.exe」静态解包（原包 `canvas-app` v0.0.5），React 19（@xyflow/react + Zustand + Dexie/PixiJS）。集成只取静态解包资源，未跑安装器或 `SimpleCanvas.exe`。

## 只读 bundle 边界（硬）

- `canvas/assets/index-*.js|.css` 只读禁改；升级＝整体替换 + 重核契约。当前 `canvas/assets` 与解包 `dist` 逐文件 SHA-256 一致。
- `branding-patch.js` 运行时替换侧栏作者/收款码，bundle 内留旧文本＝有意边界，别为改品牌动 bundle。映射 `大桶子ai`→`阿亮啊`、`wmxwz1`→`liangliang_0314`、`hub.datong-ai.cn`→`github.com/xinxin620`；`donation-qr.png`（稳定名＝bundle 兼容回退）与带日期收款码（运行时首选）同内容。
- `model-patch.js` 依赖 bundle 内只有 yunwu 一个 vendor → 无法把 `grsai` 变 vendor，改走「Base URL 指第三方 + 拦截请求改协议」；模型目录/勾选归 API Profile，`model-patch` 只展示 `selectedModels`。
- 换/升级 bundle 必重核：资源路径、React 根、`window.electronAPI` 方法、IndexedDB 格式、保存/下载路径、启动遮罩、各补丁依赖的 DOM 类名与内部数组。

## 补丁清单

API 类补丁（`api-profiles`/`text-api`/`video-api`/`voice-api`/`model-patch`/`model-combo-patch`/`yunwu-pricing`/`usage-meter`/`text-node-model`/`text-template`/`skill-templates-data`）见 `docs/canvas-api.md`；
  设置整页类（`settings-page-patch`/`settings-skill-patch`/`settings.html`/三张根卡）见 `docs/canvas-settings.md`。

| 文件 | 职责 | 边界 |
| --- | --- | --- |
| `index.html` | 宿主/遮罩/版本守卫（缺或过期自动重定向） | 遮罩根有内容才消失，12s 未加载出诊断 |
| `web-bridge.js` | 兼容层：网络/文件/目录/API 配置 JSON/窗口/诊断/OSS | 落盘回显绝对路径，绝不回 `webdir:`；桌面能力不伪装成功 |
| `storage-migration.js` | 清「轻语漫剧」残留键/库，留预设与 API Profile | 只删 IndexedDB 会被 bundle 回写复活 |
| `comfy-pool.js` | 无 DOM 多后端任务池，选机/解析唯一落点 `__MS_COMFY_POOL__` | 取不到 POOL 退各自旧解析 |
| `comfy-patch.js` | 「ComfyUI设置」多卡 + 入池 + 工作流勾选 | 密钥不进 URL；`/prompt` 即真跑，只显式点击才提交 |
| `comfy-workflow.js` | 无 DOM「编辑→API」转换器 `__MS_COMFY_WORKFLOW__` | 子图 `flatten()`；放行 API 格式输入 |
| `comfy-node-patch.js` | 画布 ComfyUI 节点入口 + `ms-comfy-card` | 建节点必须 `type:"canvasNode"` |
| `video-node-patch.js` | 补「视频」入口 + 共享连线校验唯一包装点 | 包装体绝不闭包捕获当时 state |
| `voice-node-patch.js` | 补「语音」入口，按原生 `audio` 形状建节点 | 不包装共享校验（归 video-node-patch） |
| `image-inspector-patch.js` | 图片/文本原生 `.inspector` 重排为节点下方浮动卡 | 选中判定按类别命中优先 |
| `video-inspector-patch.js` | 视频节点自建卡（bundle 不渲染视频原生面板） | 上游计数现算，不写死假数字 |
| `voice-inspector-patch.js` | 音频节点自建卡 | 漏注册进 `index.html`＝点了没反应无报错 |
| `gallery-patch.js` | 所有来源插图片节点唯一入口（右侧 iframe 抽屉） | 别再写自定义 drop（与原生双触发出两张图） |
| `text-node-drag-patch.js` | 文本节点「双击编辑 + 正文可拖」 | 别处聚焦 `.canvas-node__richtext` 写字须先 dblclick |
| `minimap-patch.js` | 小地图只动五处 | 面板底色/节点色保持 bundle 原样 |
| `upload-media-patch.js` | 「上传」支持音视频（DOM 捕获层截 `change`） | 纯图片放行交原生 |

## `web-bridge.js` 桥接契约

- 方法面：原 Electron preload 暴露 26 个 IPC，桥接保留这 26 + 新增 `pickApiConfigDirectory`/`saveApiConfigFile`/`readApiConfigFile`＝29 项挂 `window.electronAPI`。扩展不代表所有网络/原生能力可用。
- 落盘返**显示用绝对路径**（bundle 只认 `file://` 与「盘符:\」，回 `webdir:` 让 `<img>` 只剩文件名）；路径经 handle 键映射回目录（见 `docs/keys.md`）。走 `writeOrReuseFile`：同名字节一致即复用，避免 `-2`/`-3`。
- comfy 图片自动入库链（`executeWorkflow`→`Jg`→`saveMediaAsset`）落盘成功后从 `payload.sourceUrl` 的 `/view?` 反解 base/name/subfolder/type，`POST /__comfy_cleanup/` 删 ComfyUI 原件（已存一份不可还原防双份；仅本机、失败静默）。
- `appendDiagnosticLog` 降噪纠偏（bundle 只读、标签硬编码「云雾 Banana」且劫持后失真）：`runtime` 前缀进行中/成功类丢弃，失败/超时保留但去 headers/bodyBytes、截断 bodyPreview，「云雾 <家族>」按日志 url host 改写实际服务名（openlux 保持云雾）。别把「请求返回错误/发送失败」误并入丢弃正则。


## 实体

| 实体 | 结构要点 |
| --- | --- |
| Workflow | 节点/边/分组/名称/参数，导入导出 `.json`/`.dtworkflow` |
| ComfyUI 连接配置 | `{version, activeId, poolIds:[], profiles:[{id,kind,name,baseUrl,apiKey,selectedWorkflows:[]}]}`；内置 local/cloud 永存，新增 `cloud-<8位随机>`；`activeId`＝当前配置（勾选/展示）、`poolIds`＝自动分配池成员，解耦。旧 v2 首读迁移 `poolIds=[原 activeId]` |
| ComfyUI 提交 | `{prompt:{"<节点id>":{class_type,inputs}}}`，节点 id 用编辑格式原始数字串，连线 `[上游id,输出槽]`；完成看 `history/<promptId>`（`status_str==="error"` 失败）否则 `queue_running`/`queue_pending`；结果 `outputs[*].images[]`，`view?filename&type&subfolder` 取回 |
| `/__textapi/` 代理 | `GET/POST /__textapi/proxy?url=<绝对地址>`，文本/视频/语音共用，仅本机；只校验 http/https 绝对地址，`Authorization` 原样透传；404「接口不存在」＝server.py 旧版，重启 `start.bat` |
| `/__comfy/` 代理 | `GET/POST /__comfy/<path>?base=<url>`，只允本机 http/https，拒远程 http 与越界；`X-MS-Comfy-Key` 转上游 Bearer；无状态→池多台零服务端改动。上游共用 `upstream_request`（keep-alive 复用＋10048 退避重试：轮询攒 TIME_WAIT 撞本地端口＝假「不可达」，见 docs/conventions.md）。`/__comfy_cleanup/` 硬拒非 loopback→云端机原件留输出盘 |

API Profile（图/文/视/音）字段与四域配置信封见 `docs/canvas-api.md`。

## 共同契约（跨补丁，改一处=核所有处）

- **fiber 取数**：活 state 读取器真身＝`hook.queue.getSnapshot`（React 19 `useSyncExternalStore`；`hook.memoizedState`/`queue.lastRenderedState` 是渲染前冻结快照，只扫后两者＝永远拿旧 state，「右键副本后卡片贴原节点」根因）。
  zustand store 是可调用函数（`typeof==="function"` 挂 getState/setState/subscribe），候选谓词只认 `"object"` 会把整个 store 拒掉（小地图拖框没反应根因）。九个各自 require fiber 遍历的补丁（image/video/voice/comfy/text-node-model 的 node+inspector、text-template、upload-media）同口径，别再只改一处；
  `video-node-patch.findReactFlowStore` 是另一套谓词（`nodeLookup`/`updateNodeInternals`）。
- **建节点三拍**：`replaceCanvasState` 建的节点不被自动测 handleBounds→建完必须调 `__MS_VIDEO_NODE_PATCH__.measureNode(id)`，否则「新建连不上、刷新才好」；连线放行只在 `video-node-patch.allowsConnection` 包一层（套娃＝互踩）。
- **双 iframe 缓存同步**：画布(`index.html`)与设置(`settings.html`)两个独立同源 iframe，各把 API 配置缓存在内存（`profileState`/`textState`/`voiceState`/`videoState`/`comfyState`），一边改另一边默认不重读。API 类补丁 + `model-patch` 都挂 window storage 监听：命中各自 key 时重读 state + `publishActive*` + 重渲染，新增同类缓存补丁必须补这监听；
  `storage` 只在非写入方 frame 触发，监听里只读不回写。外壳「应用到画布」走 postMessage→重载画布 iframe src，与 storage 监听互为兜底。
- **窄窗风险**：bundle persist 整对象覆盖式写入（`partialize` 全量、无跨标签合并、bundle 无 storage 监听→最后写者胜）；真正危险＝「画布正在编辑时切设置页改配置」。规避：切设置页时画布别在改、改完点「应用到画布」重载再同步。
- 价格/规格宁缺毋滥：查不到显裸名/「—」，绝不猜价、绝不抄没点名的值（`yunwu-pricing`/`usage-meter` 同口径，见 `docs/canvas-api.md`）。

## 浏览器能力边界

- CORS 不能绕过；桥接层不接管系统代理。上游被 CORS 拦→回退 `/__textapi/` 是四域共用通道，两条路都失败才报错。
- 读不了任意 Windows 绝对路径，需上传或 Chromium 选素材目录；`webdir:` 是 handle 键非路径。`showDirectoryPicker()` 须在发起点击的那个 JS 上下文、其首个 `await` 前同步调用（transient user activation），否则丢激活；同源 iframe 在自身点击栈内直调也能弹，委托别的窗口在 postMessage 回调里弹必被拒（抛 NotAllowedError）。
- 资源管理器打不开；「查看目录」＝桥接 `LOCAL_FOLDER_OPEN_PATHS`（根名→绝对路径）查到后走 `server.py` `ALLOWED_FOLDERS` 白名单接口打开，结果用事件 directory-opened 回传。根从 `画布\images` 上移到 `画布` 时两处写死路径都要同步（桥接映射 + server 白名单）。文件保存优先 File System Access 写已授权目录，失败才回退下载。
- `clipVideo()` 网页版必失败（无 FFmpeg）；最大化用 Fullscreen API，`window.close()` 受策略限制。

