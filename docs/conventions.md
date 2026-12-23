# 长期约定 / 踩坑总则 / 视觉（跨域）

> 只记**长期有效**的决策、约定、坑。域机制 → `docs/<域>.md`；键位 → `docs/keys.md`；验收 → `docs/accept/*`；变更史 → `git log`。与代码冲突以代码为准并就地改写本文。

## 项目定位
- 动漫网站项目，品牌「漫时光 / MANSHIGUANG」，面向中文二次元用户；根目录 `D:\data\workData\agents\Projects\msg`。
- **零依赖静态原型**：无构建、无 npm、无后端框架、无数据库表；状态全在浏览器存储 + `C:\Users\liliang\msg`。
- 四个入口：主站 `index.html`、工作台 `studio/index.html`（主站导航指向）、画布 `canvas/index.html`、资产库 `gallery/index.html`；后两者可直达但不进主站导航。
- 本地服务：`start.bat`/`stop.bat` → `python server.py 4173`。涉及目录授权、文件保存、资产索引必须经它访问，**不能双击 `file://`**。
- 番剧/制作公司/社区帖子/用户全为**原创虚构数据**；主视觉是原创 `assets/hero-art.svg`，卡片封面由 CSS 渐变生成。

## 硬约定（改代码前必读）
| 约定 | 内容 |
| --- | --- |
| 缓存版本号 | 全站资源统一 `?v=YYYYMMDD-N`；`canvas/index.html`、`studio/index.html` 的版本守卫必须与脚本 `?v=` 一致，否则旧标签页继续跑旧补丁。改前端整体提升一次 |
| bundle 只读 | 不手改 `canvas/assets/index-*.js|.css`；升级＝整体替换 + 复测桥接契约。浏览器适配一律写在 `canvas/web-bridge.js`、`canvas/*-patch.js`、`studio/assets/studio.js` |
| 不得假装成功 | 未授权、读不到路径、缺 FFmpeg、打不开资源管理器、桥接映射缺失——一律中文报错或写明降级；桥接拒绝 `throw new Error(中文)`，禁止假数据/假提示掩盖 |
| 种子数据负责到底 | 写进用户 localStorage/IndexedDB 的种子，功能下线时必须一并清理。原生 bundle 会把数据读进内存再整体回写，**只删 IndexedDB 会复活** |
| 临时脚本 | 一次性补丁写入器、headless 自测、截图脚本统一放 `_scratch/`（已 gitignore），不得被正式代码引用 |
| 主站导航外链 | 桌面 `.desktop-nav` 与移动 `.mobile-menu` 各两条外链（工作台、资产），均 `target="_blank"`；主站不直链画布 |

## 坑（跨域通用）
- **同名函数陷阱**：同一文件别留两个同名函数声明——提升让后者悄悄覆盖前者，路径跑偏且不报错。改完除 `node --check`，还要确认「实际生效的是哪一个」。
- **重绘陷阱**：别用序列化后的 `innerHTML` 与模板字符串比较决定是否重排（浏览器规范化布尔属性与空白→永远不等→每秒重绘并替换按钮节点，表现「点了没反应」）。缓存上一次写入的模板再比较。
- **目录授权时机（正解）**：`showDirectoryPicker()` 必须在**发起点击的那个 JS 上下文、其首个 `await` 前**同步调用（transient user activation）。
  同源 iframe 在自身点击栈内直调一样能弹；**委托别的窗口在 `postMessage` 回调里弹必被拒**（抛 `NotAllowedError`）。
  旧断言「iframe 授权不可靠、必须顶层窗口授权」是错的（当初用程序化点击自测，没激活误判）。
- **点击类交互验证**：`.click()` 合成事件绕过命中测试，会掩盖节点被反复重挂的问题。验证按钮可用性别用合成点击，先埋 MutationObserver churn 探针或用可信输入。
- **补丁注入原生 React 容器**：只追加 DOM + CSS `order` 排序且必须可重入（React 每帧整体重写 className/子节点）；多补丁抢同一插槽会互踢重挂 → 真鼠标事件落不到同一节点。
- **`hidden` 属性会被显式 `display` 压过**：凡靠 `hidden` 收放的元素，其类若设了 `display:grid/flex/…`，UA 的 `[hidden]{display:none}` 直接失效（整屏遮罩常驻、页面点不动）。新页面必带全局兜底 `[hidden]{display:none!important}`（story/workshop 已补）。
- 价格/规格宁缺毋滥：查不到显裸名/「—」，绝不猜价、绝不抄没点名的值。
- **本机服务转发别用 urlopen 裸短连接**：轮询/探测每 2~4s 一条新 TCP，Windows 上关掉的连接留 TIME_WAIT 数分钟，攒够后新连接本地端口撞号→`[WinError 10048]`，前端误报「不可达」并冷却换机（上游其实活着）。`server.py` 统一走 `upstream_request`：keep-alive 按 target 复用（闲置 TTL 55s）＋10048 退避 0.35s 重试一次＋3xx 自跟（≤3 跳）；系统代理命中时退回 urlopen 保语义。
- **开详情别把 await 串在切视图前**：卡片点击处理器若 `await 盘扫 + 网络取参` 后才 `view=详情; render()`，机器慢/占锁时＝「点了半天没反应」。
  正解＝先占位切视图（`cur.scanning` 显 spinner）再后台回填；回填链挂**重入令牌**（自增 seq，每段 await 后校验一致才写 state，防连点/切页把旧结果盖到新对象）；取参网络挪到切视图之后。
  盘扫超时守卫**只在交互路径显式传 timeoutMs 启用**（写盘后回填的后台调用别超时，否则已落盘却因守卫抛错断收口）；逐段 listDir 的扫描收成「一次列目录＋内存归组」（`motion-data.js` 的 `listVideosAll`/`adoptedFrom`）。

## 视觉主题「夜航星海」
- 沉浸、精致、轻赛博；不用模板站/门户式密集布局/廉价霓虹感。动效只服务氛围与层级，不高饱和大面积闪烁。
- 核心色板（完整表见 `README.md`「设计系统」）：背景 `#070B18`／次级 `#0D1428`／卡面 `#141D36`／星云紫 `#7C5CFF`／冰蓝青 `#22D3EE`／月光粉 `#FF6FB5`／星芒金 `#FFD166`／主文字 `#F7F8FF`／次要 `#99A4C5`。
- 字体：圆润标题 + 清晰中文正文 + 几何英文辅助。
- 图标定稿：保留用户原版 MSG 字形/字距/比例（不重描），统一改星空金 `#FFD166`；深蓝渐变底 `#111A3E → #070B18` + 蓝紫光晕 + 青蓝倾斜椭圆轨道 + 金/青/粉星点，圆角约边长 24%。
  同步项：`assets/favicon.ico`（16→256 多尺寸）、16/32px PNG、Apple Touch Icon、`assets/site.webmanifest`、`canvas/icon.ico`。
- 工作台/导演台/任务页是**浅色**一套 token（抄 `studio.css` `:root`），与主站深色不同——别把主站夜航星海套到这些页。

## 协作与最小改动
- 动手前先读 `AGENTS.md` 与相关代码；新增能力优先沿用已确认方案，保持零依赖。
- **只改明确要求改动的部分**：修 bug 不顺手改无关代码，不做顺带格式化/重构。
- 每次改完 `git diff` 核对只动了预期范围；静态检查（`node --check`、`python -m py_compile server.py`、`git diff --check`）要实跑，没跑过不得声称通过。
- **改完先停下等用户实测**；确认后才提交/推送，commit message 由用户提供，未获要求不自作提交推送。
- 历史教训：「从资产库拖姿势图到画布出现两张图」＝补丁自定义 drop handler 与画布原生 handler 同时触发。给画布加交互前先确认原生是否已处理。

## Git 推送
GitHub 直连经常超时/被重置（`Failed to connect to github.com:443`）。直连失败走 socks5 代理：

```bash
git -c http.proxy=socks5://127.0.0.1:7897 push -u origin main
```

覆盖远端历史用 `--force-with-lease`，推后 `git status -sb` 确认与 `origin/main` 一致。
**多 worktree 共用同一个 stash 栈**，别的会话可能 push/pop——绝不用裸 `git stash`/`git stash pop`，需要暂存就临时 WIP 提交。

## 当前边界（未接入的能力）
- 无视频播放器、无登录、无社区后端、无内容 API、无数据库、无画布服务端——相关按钮是演示反馈。
- 第三方 AI / OSS / 上传接口受 CORS 限制；自定义代理设置无法接管浏览器网络栈。
- API Key 同时存在当前浏览器与应用数据目录的明文 JSON 里：无服务端同步、不能安全共享。**不要把密钥、绝对路径、生成的配置写进仓库、日志或提交**。
- 文本节点仍用原画布云雾模型名（未接第三方文本模型）；第三方真实出图未验证（缺有效 Key）。
- 画布视频节点只能创建/显示/连线/随工作流保存；bundle 视频模型注册表为空，点运行本地报 `Video model config is missing`，实测不发网络请求。
- 原 Electron 桌面独有能力（FFmpeg、Node 网络栈、任意本地路径、原生窗口）在网页版一律明确降级。
