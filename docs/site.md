# 主站（index.html + assets/app.js）

> 域记忆。AGENTS.md 路由到这里。无构建、纯静态 IIFE；跨域存储根模型见 `AGENTS.md` 硬边界。
> **主站仍是演示原型**：番剧、用户、社区内容均为原创虚构数据；没有视频播放器、登录、服务端收藏或真实社区接口。

## 组成
- `index.html`：SPA 骨架（`main > .page[data-page]` 容器）+ 版本守卫。
- `assets/app.js`：全部渲染与事件逻辑。
- `assets/styles.css`：样式；尾部 `main > .page{display:none}` 是 tab 显隐机制的一部分，勿动。
- `assets/media-fsa.js`：素材页的授权目录扫描层，复用 `story/assets/story-fs.js` 的 FSA 句柄（同源共享 `story:projects` 授权）；由 `media/index.html` 加载。
- `server.py`：枚举/预览/上传/回收端点（`__media_index` / `__media/` / `__media_upload`）。

## 导航（SPA）
- hash 路由：`#top/#library/#ranking/#schedule/#community/#websites`；`pageFromHash` + `hashchange` 支持刷新恢复到当前 tab。
- `showPage(page)` 切 `.is-visible`；锚点点击统一委托（桌面菜单/移动菜单/页脚共用一套 `a[href^="#"]` 处理），页外 id 走 `scrollIntoView`。
- **新增 tab 必须同时改四处**：`index.html` 两处导航（桌面 + 移动/页脚）、`.page` 容器、`app.js` 的 `PAGES` 集合、对应数据源。
- `init()` 是唯一初始化入口；`setupEvents()` 统一绑定事件；画布/资产入口一律 `target="_blank"`。

## 数据源（改数据 = 改文件，无在线编辑）
- `data/{anime,schedule,websites,community}.json`：`app.js` 启动时 fetch。**改 `server.py` 须重启，改 `data/*.json` 刷新即生效。**
- 已无「数据管理」tab（原在线 JSON 编辑 / 上传 / 海报面板整页移除）；`/__data/` 端点已无前端调用方，`server.py` 仍保留。
- 首页推荐 = `animeLibrary` 中 `featured:true` 的番（无则回退第一部），**别写死 id**。
- `animeLibrary` 是番剧唯一数据源；`renderAnimeGrid()` / `renderRanking()` / `renderSchedule()` / `renderSearch()` / `renderWebsites()` + `renderWebsitesFilter()` 分别渲染。
- 观看进度键（`animeId` → 已看集数数组，键名见 `docs/keys.md`），「继续观看」区与选集/立即观看都联动它。
- 排播唯一数据源是 `scheduleMap`，周几/时间由 `broadcastSlot(id)` 反查；`animeLibrary` 不再存 `day`/`time`。
- hero 区由 `renderHero()` 从 starlight 派生，勿再写死内容。
- 网站大全数据源 `websiteDirectory`（按行业大类分组，每组 `sites[]` 含 `name`/`url`/`desc`）；筛选状态 `state.websiteFilter`。

## 番剧真实海报
- 图片放 `uploads/posters/`（或走 `__media_upload?dir=posters`），再在 `data/anime.json` 给该番写 `anime.image` + `imageRoot`（**成对**，值为 `posters/cover-<id>.<ext>` 与根下标）。
- `coverMarkup` 有图渲染 `.cover-photo` 照片封面、无图保持汉字渐变默认；hero 海报同步。

## 素材管理页 media/（唯一属主，主站与工作台共用）
- `media/index.html` + `assets/media.js` + `assets/media.css`：自包含独立页。主站 `#media`＝iframe 托管（首显才赋 src，免开机扫盘）；工作台左栏「素材管理」＝同一页。app.js/styles.css 内不再有 media 代码。
- 三源扫描都走本 frame 顶层直连 IDB（media 不在 story-fs HOST 名单，`isEmbedded` 恒 false，不弹系统框）。

| 源 | 内容来源 | 上传落点 | 删除 |
| --- | --- | --- | --- |
| 画布 | GET `__media_index` 枚举 `ALLOWED_FOLDERS` 根（画布根递归收 images/videos/audio + msg + uploads） | `uploads/` 根（`__media_upload`，accept 含文本类） | server move 进根 `.trash`（可 restore 平铺回根） |
| 剧情导演台 | `media-fsa.js` 扫授权根 `导演台/<项目>/剧集/EPxxx/{assets,videos,videos/manual}` + `上传/` | 项目根 `上传/` | `trashMove` 复制进项目根 `.trash/` 再删原件 |
| 数字人视频 | 扫根 `bridge:motion`（`mroot:`）两层 `数字人/<项目>/<作品>/{videos,audio,drive}`（根名＝数字人塌陷去层；根层散作品归未归类；旧 `webdir:` 单层）+ `上传/` | 项目根 `上传/` | 同上 |
| 图片工坊 | 扫根 `bridge:workshop`（`wroot:`）`<sub>/出图/<主题>/<卡id>/`（`media-fsa.scanRootDomain`；`sub=effectiveSubdir`）+ 根 `上传/` | 根 `上传/`（`uploadToRoot`，无项目选择直接开框） | `trashMove` 进根 `.trash/` |
| 音色库 | 同上，根 `bridge:voices`（`vroot:`）`<sub>/音色/<分组>/<卡id>/` | 根 `上传/` | 同上 |

- 五源均可上传、均可勾选批量删 + 每卡单删（共用 `removeOneMediaItem(item)`）；工坊/音色＝单层根域源，`hasRoot` 只 query 不弹窗，未授权进 noAuth 提示。
- FSA 源上传：点按钮先弹**项目选择层**（`listAuthedProjects` 只列已授权项目），选完点「选择文件」才在手势链内开框；`uploadToProject` 落项目根 `上传/`（重名加 `-N`，accept 只媒体）。两源扫描都纳入 `上传/`，group 名 `<项目> · 上传`，传完即在列表可见。
- 预览走 `readBlob` + `createObjectURL` 缓存；另提供下载、复制路径。
- `trashMove` 保相对路径 + 秒级时间戳前缀，可手动找回；**大视频复制慢**（确认框已提示）。
- 画布源响应返回相对路径清单与 `roots`（**前端不写死路径**，root 下标由响应给出）；预览 `/__media/<rel>?root=N`；仅本机、限深 6、上限 4000、跳过 `.trash` 等目录。
- `POST /__media_upload/?name=<文件>[&dir=posters]`：原始字节流式写 `uploads/`（第 3 根，`.gitignore` 不入库）；`dir` 只认 `UPLOAD_SUBDIRS` 白名单；扩展名限 `MEDIA_INDEX_KINDS`；文件名取 basename 防穿越；重名加序号；`.part` 原子改名；2GB 上限；仅本机。前端 XHR 带进度、完成自动重扫。
