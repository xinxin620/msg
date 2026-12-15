# 画布节点与 inspector

> 属主：`canvas/` 下 `video-node-patch`、`voice-node-patch`、`image/video/voice-inspector-patch`、`gallery-patch`、`text-node-drag-patch`、`upload-media-patch`、`minimap-patch`。域主见 `docs/canvas.md`。
> 只写「为什么这么做 + 坑」；DOM 类名/字段清单 grep 源码。

- **`video-node-patch.js`**：bundle 把 `video` 的 `acceptsInput`/`canOutputTo` 裁空、`audio` 孤岛且渲染 handle 与视频同段→连线放行集中写这里（唯一包装点 `allowsConnection`，其它补丁不得再包）：`ALLOW_INTO_VIDEO`＝文本/图片/图片类上传/音频→视频，`ALLOW_INTO_AUDIO`＝只有文本→音频（原生 tts 只读 `qv().upstreamTexts` 进请求体 `text`，放行图片进音频＝伪功能），
  `ALLOW_INTO_COMFY`＝文本/图片/音频/图片类上传→comfy，`ALLOW_OUT_OF_COMFY`＝comfy→图片/视频（bundle 矩阵 `yt` 无 comfy 键原生一律拒），都先查成环，输出侧仍按原表拒。
  
  音频→视频只是拓扑与执行顺序，不是口型/配音参考（全库 `audio_url`/`driving_audio`/`lip_sync`/`mixAudio` 命中 0，别宣称音色已生效）。当前 bundle 无视频模型，运行报 `Video model config is missing`，零请求不误扣额。建节点走 `replaceCanvasState`、菜单竖 flex 只能追加末尾用 CSS `order` 排。
- **`voice-node-patch.js`**：按 bundle 原生 `audio` 形状创建。bundle 类别枚举没有 `voice`→`category:"voice"` 不被任何链路识别（空壳不发请求）；用原生 `y_(q.Audio)` 字段 `audioMode/audioModelId/audioLanguage/audioGender/audioVoiceId/promptText`；不包装共享校验。
- **`image-inspector-patch.js`**：图片/文本原生 `.inspector` 重排为节点下方浮动卡；底部「模型设置」跳 API 来源设置（`openApiSettings(kind)`，按 kind 查 `API_SETTINGS_TARGETS` 表，新增 API 域只加一条不写分支）。挂 `window.__MS_IMAGE_EDITOR__`。跳转：弹窗未开时侧栏条目未渲染，先点 `.sidebar__icon-btn[title=模型与接口设置]` 再轮询；
  图片项是原生条目（api-profiles 只把「API 来源设置」改名「图片API来源设置」）按文本匹配兼容旧文案，文本项按 id 优先。模型列表统一**向下展开**：bundle `.inspector .action-panel__dropdown` 写死向上须 `!important` 反向，且整条祖先链（`.inspector__body`/`.action-panel__body` 等）全 `overflow:visible`，只放开一层仍被上层裁；
  `fitModelDropdownHeight()` 按「下拉顶到视口底」收敛 max-height。监听挂 document 捕获阶段（原生在 React 根 `stopPropagation`）。**选中判定按类别命中优先**（`getSelectedNodeByCategory()`）：fiber `selectedNodeId` 与 DOM `.react-flow__node.selected` 都可能滞后，两边各 `matchCategory`，都命中→DOM 优先，只一边→命中方，都不中→null 交 DOM 兜底。
  `getActiveNodeScreenRect` 在 measured/缓存/`node.width` 全缺时返 null 不硬锚，严禁退回 260×120 假尺寸。
- **`video-inspector-patch.js`**：视频节点全自建卡（bundle 完全不渲染视频原生面板，无按钮转发）。参数写 `aspectRatio/videoDuration/videoResolution`；选比例补 `aspectRatioMode:"fixed"`+`aspectRatioUserSelected:true` 清 `aspectRatioReferenceId`。bundle 字段大小写不统一（`720P`/`720p`）：回显忽略大小写、写入用列表值。
  「模型设置」弹窗没开时 tab 不存在，先点齿轮开弹窗再轮询（直接 `getElementById().click()`＝没反应）。预览不能用 `setFullscreenImage`（只渲染 `<img>`）→自建 `#ms-video-viewer`，取源 `toPlayableSource`。菜单候选 `menuVideoModels(profile)`＝`selectedVideoModels(profile)`（只列已勾选），点选写 `node.data.videoModelId`。
  上游数字 `upstreamStats()` 现算（图片按 bundle `Yv` 口径＝`image` 与 `upload`+`assetType=image`）。有音频入边→「并入配音文稿」`mergeAudioScripts`（上游音频 `promptText` 追加进视频），hint 写「生成前会先跑配音（扣费）」。
- **`voice-inspector-patch.js`**：必须在 `canvas/index.html` 注册；漏注册唯一表现＝点音频节点什么都不出现、无报错——排查「弹框不出现」先核对加载清单。外观与视频卡同一套，改样式两边一起对齐。参数只写 `audioVoiceId/audioLanguage`（候选 bundle `Fh` 全部 18 音色）；模型不重复列（同字段两入口＝误以为参数面板才生效）；请求体不带 `audioGender`，做「性别」参数＝伪功能，改由音色名标男女。
  标签走 `displayModel()`（调 `__MS_VOICE_API_PATCH__.effectiveModel`，与实发同一 `pickVoiceModel`）。建边调 store 原生 `onConnect({source,sourceHandle:null,target,targetHandle:null})`、断边 `deleteEdge(edge.id)`，别用 `st.setState({edges:…})`（zustand state 上没有 `setState`）；
  `onConnect` 拒绝静默→回读 `findTextEdge` 再提示。bundle `Lv=new Set([text,image,video])` 不含 audio→「运行全部」不自动排音频，只能手动生成；`st.executeNode` 会先跑上游文本节点。试听自建 `#ms-audio-viewer`，id 须区别于 `ms-video-viewer`。
- **`gallery-patch.js`**：所有来源插图片节点唯一入口；侧栏「姿势/服装/人像库」改右侧 iframe 抽屉。仅抽屉路径自动新建 Image Asset 节点（复用隐藏 file input 派发 `change`），独立标签页 BroadcastChannel 路径只进合成台；别再写自定义 drop handler（与原生 onDrop 双触发出两张图）。
- **`text-node-drag-patch.js`**：bundle 正文壳 `canvas-node__text-editor-shell` 带 `nodrag`→按住正文拖不动。平时去 `nodrag` + 富文本 `contenteditable=false`，双击进编辑（`caretRangeFromPoint` 定位），Esc/点外退出；React 重渲染还原→MutationObserver + 400ms sync 纠正，编辑态 `data-ms-text-editing` 防误清；
  `dblclick`/`pointerdown` 挂捕获先于 React Flow。
- **`upload-media-patch.js`**：放开上传 input `accept` 到 `image/*,video/*,audio/*`，document 捕获阶段 `change` 拦截（`stopImmediatePropagation`）。根因只读 bundle：input 写死 `accept:"image/*"` + `addAssetFiles` 里 `if(!o||o!==J.Image)` 非图片进失败名单。纯图片放行交原生；
  含音视频才拦→自己落盘 + 建 `category:"upload"` 节点（`assetType:"video"/"audio"`、`results[0].mediaUrl=localPath=saveMediaAsset.filePath`）。建完必须 `measureNode`；写节点前现读最新 state（图片 `addAssetFiles` 异步，滞后快照回写会抹掉）。音频波形复刻 bundle `wC`（`decodeAudioData`→72 桶，失败回原生平条）。
  用途边界：上传音视频只作 ComfyUI 参考（`injectUpstreamMedia`），不进 bundle 原生云雾视频请求体（全库无承载字段）。
- **`minimap-patch.js`**：面板底色/节点色保持 bundle 原样（深色高对比已否）。只动五处——① 固定导航框 `.ms-minimap-nav`：宽高各面板 1/3（`navSize()` 现写比例不写死像素），`#2f8ef7` 3px 描边；拖框每帧 `navPanTo`→`centerViewport(f.x,f.y,0)`（位移 ≤4px 纯点击不触发），非拖拽 `syncNav` 钉回视口中心投影（取不到原地不动绝不每帧强钉），坐标统一 `minimapPointToFlow`，move/up 挂 window。
  ② 点击定位：bundle 无 `onClick`→document 捕获记起点、位移 ≤4px 才跳。③ 视口遮罩整条 `fill:none;stroke:none` 隐藏（bundle 双矩形按 flow 坐标画缩放必变）。④ 面板边框只压 `border-color:#8f8880`。
  ⑤ 节点最小尺寸：按 `min(rect.w/vb.w, rect.h/vb.h)` 现算→非等比 `scale()` 放大到最低 6px（`transform-box:fill-box`+`vector-effect:non-scaling-stroke`），上限 10×。bundle `viewBox` 以 flow 坐标表达→CTM 反算即画布坐标；点击监听挂外层 div 非 svg；写视口只走 `__MS_VIDEO_NODE_PATCH__.centerViewport()`。