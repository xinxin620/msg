# 视频发布（publish/）

> 域记忆。AGENTS.md 路由到这里，再进 `publish/assets/publish-data.js`、`publish.js` 头注释。键位见 `docs/keys.md`。

## 定位（先认清做不到什么）
- **半自动备稿台，不是发布器**：本页不向任何平台发请求、不存 cookie/token、不接 OAuth。真实发布需平台开放 API + 企业资质 + 登录态，本地纯静态站拿不到；浏览器也不允许本站把文件塞进第三方页面的上传框。
- 「去发布」＝三件事：① 拼好的文案进剪贴板 ② 新标签打开该账号的上传页 ③ 记一条发布历史。剩下的（拖文件、贴文案、点话题、按发布）由人在平台页面上完成。
- 发布结果本站无从得知：`published` 状态＝「已执行过去发布」，不代表平台上真发出去了；历史按执行时刻记。
- 图集发布 / 文章发布 / 真实定时发布**不做**（无对应能力，宁缺毋占位——同 `docs/studio.md` 任务队列那条教训）。

## 组成
| 件 | 要点 |
| --- | --- |
| `index.html` | 六分区 `<section data-tab>`（`overview/compose/drafts/history/calendar/accounts`）+ 四个弹层（选片 / 文案兜底 / 账号编辑 / 确认）+ 自带 sprite。守卫 `currentVersion` 与 `studio.js` 里注册的 `?v=` 一致 |
| `assets/publish-data.js` | 纯逻辑/存储层 `__MS_PUBLISH__`：`PLATFORMS`/`TABS`、草稿·账号·历史读写、`composeText`、`buildMonth`、`today`。无 DOM |
| `assets/publish.js` | 视图层：分区切换、工作概览（统计卡+发布平台/发布账号两块+今日待发+最近动态，素材计数走五源扫描只数不预览）、备稿台、选片弹层、去发布、草稿/历史/账号三张列表 |
| `assets/publish.css` | 抄 story/voices 同一套浅色 token（禁紫、无特效）；`.pub-tabs`/`.pub-compose`/`.hst-*`/`.cal-*` 为自有类 |

## 复用（不新写等价物）
- **选片＝素材管理五源**：`assets/media-fsa.js` 的 `scanStory/scanMotion/scanWorkshop/scanVoices`（item 带 `token/path/name/kind/size/mtime/group`）+ canvas 源 `GET /__media_index/`（带 `root/path`）。预览：FSA 走 `srcFor(item)`（blob URL 缓存，`dispose` 统一 revoke），canvas 走 `/__media/<rel>?root=N`。弹层只列视频。
- **AI 写简介**＝`story/assets/story-gen.js` 的 `__MS_STORY_GEN__.generate({system,user,signal,maxTokens})`（返回 `{content,…}`）：只读同源 LS 的画布文本 API 配置，直连被 CORS 拦时自动走 `/__textapi/`。未配 API 时 `generate` throw 中文错，本页 toast 出来。
- **打开所在目录**＝`POST /__open_folder`（仅 server 白名单根内的 canvas 源可用；FSA 源只给「复制路径」）。
- 弹层/确认/toast/网格三档＝抄 voices 同款（原生 `confirm`/`prompt` 在 iframe 内被静默吞，一律页内弹层）。

## 数据形状
```
draft   {id,title,desc,tags,video,accounts:[账号id],scheduleDate,publishedAt,publishedVia:[账号id],note,createdAt,updatedAt}
video   {src:"fsa"|"canvas"|"local", name, path, token?, root?, rel?, size, mtime, lid?}
account {id,platform,name,home,upload,note}      history {id,at,draftId,title,platform,accountId,accountName,videoName,path,action:"opened"|"copied"}
```
- 状态由字段推导（不单独存）：`publishedAt` → 已发；否则 `scheduleDate` → 已排期；否则草稿（`draftStatus`）。
- `tags` 存原始空格串，`composeText` 才拆成 `#话题`；文案＝`标题\n\n简介\n\n#话题`。
- 上限：草稿 60 / 账号 30 / 历史 200，`trim()` 先淘汰已完成的旧行。写 LS 全部 try/catch，失败返回 `false` 由调用方 toast（隐私模式不白屏、不假装成功）。

## 坑
- **`local` 视频只存内存 `Map(lid→File)`**：几百 MB 不进 LS/IDB，刷新即失。草稿卡与选片区都要标「需重选」，引导改用素材管理里的文件（落盘的成片本来就在盘上，没必要走本地文件这条路）。
- **iframe 内 `window.open` 需要 `allow="popups"`**：`studio.js` 的 `ensureFrame()` 默认只给 `clipboard-write`，故 `WORKSPACES` 条目加 `allow` 字段按页覆写；缺了就静默不开、无报错。用户手势链内点才有效（别放异步回调里开）。
- **剪贴板在 iframe 内可能被拒**（非安全上下文/失焦）：`copyText` 走 clipboard → `execCommand` 兜底 → 再失败弹可见 textarea 让人全选复制，三级都不能省。
- **一次只发一个平台**：多平台勾选取第一个执行，避免连开多标签被浏览器拦成一排弹窗警告。
- 上传页地址只存各站创作者后台入口（`PLATFORMS.upload`），平台改版就改这一处；账号卡上可覆写，别在页面里散落硬编码。
- 日历是全仓唯一自写的日期组件（`buildMonth`，周一为首列，6×7 定长）；`today()` 用 `toLocaleDateString("en-CA")` 产 `YYYY-MM-DD`（同 `app.js` 的 `beijingDate` 口径），别用 `toISOString`（会偏一天）。
