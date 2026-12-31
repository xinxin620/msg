# 游戏中心（game/）

> 域记忆：机制、坑、契约。AGENTS.md 路由到这里；改动前先读本文件，再进 `game/assets/game.js` 头注释。
> 独立静态子应用，与 `gallery/` 同构：可整页打开，也可被 `studio/` 用 iframe 嵌入。无构建、无依赖、无后端。
> 首屏是「游戏中心」hub（`GAMES` 列表卡片，现仅「看背影识人」），点卡进 `select` 屏；顶栏标题/返回态随屏切换（hub→返回首页，游戏内→返回大厅，Esc 同）。新游戏＝往 `GAMES` 加一项 + 对应屏，`showScreen("hub")` 为默认屏。

## 组成

| 文件 | 职责 | 关键坑 / 边界 |
| --- | --- | --- |
| `index.html` | 四屏骨架（游戏中心 hub / 选难度 / 答题 / 结算）+ 素材库、排行榜两个抽屉 + 自带 icon sprite | URL 版本参数与 `game.js` 的 `VERSION` 必须同步；字体链接与主站/gallery 同一套 |
| `assets/game.js` | 全部逻辑：素材归一化、出题、计分、榜单、战绩图、目录授权 | 见下表「出题与计分」「素材三来源」 |
| `assets/game.css` | 深色玻璃风格 | 变量名与 `assets/styles.css` **逐字对齐**（`--bg/--surface/--primary/--gold`…），改主站配色这里要一起看 |
| `data/roster.json` | 人物清单，**按人组织**，不是按图 | `people[].id` 是文件夹名与去重键；改名只影响显示，改 id 才影响素材 |
| `assets/backview/` | 背影素材根目录 | 一人一个子文件夹；`index.json` 是可选自动登记表 |

## 素材三来源（合并优先级：外部目录 > roster.images > index.json，取并集去重）

1. **`data/roster.json` 的 `images`**：路径相对 `game/assets/backview/`，写 `"demo-01/01.svg"`。
2. **`assets/backview/index.json`**：`{ "人物ID": ["01.png", "02.png"] }`，只写文件夹内文件名，省掉前缀；适合脚本批量生成。
3. **外部目录授权**：素材库里「授权外部素材目录」，`showDirectoryPicker()` 在顶层点击处理的首个 `await` 前调用；
   handle 存与画布桥接同库不同键的 backview 目录记录（库/store/键名见 `docs/keys.md`）。
   目录内**每个子文件夹自动成为一个人物**，未在 roster.json 登记也会出题（名字回退用文件夹名）。
   图片走 `URL.createObjectURL`，**每次重新载入前先 revoke 上一批 blob**，否则反复点「重新载入素材」内存持续涨。

浏览器读不了任意 Windows 绝对路径，所以外部素材只能靠目录授权；这三条是全部合法入口，别再加「用户填绝对路径然后 fetch」这种伪功能。

## 出题与计分

- 抽题：先过滤「本局已考过的人」，`pool` 非空就只从 `pool` 抽，`pool` 空了才回退全库。干扰项始终从**全库**取，保证候选数不因去重而缩水。
- 难度不是「图越多越难」，而是四维一起拧（`LEVELS`）：候选数 4→6→8→10、**同标签干扰比例** `similar` 0→0.4→0.75→1、取景 `crop` 1→0.86→0.86→0.6（用 `img` 的 `scale(1/crop)` 实现放大裁切）、时限 12s→9s→7s→5s、计分倍率 `gain` 1→1.2→1.5→2。
- 同标签干扰：按 `person.tags` 交集挑同类人，凑不满再补随机人。标签为空的人永远不会成为「相似干扰项」。
- 选项按 `name` 去重，避免两个按钮同名（否则玩家能靠重名猜）。
- 得分：`round((100 + 剩余时间比例*100) * gain * (1 + min(连击-1,10)*0.1))`；答错/超时连击归零，不扣分。
- 段位 `RANKS` 按分数阈值给称号，与难度无关（高难度天然分高）。

## 存储（全在浏览器，无服务端；键名见 `docs/keys.md`）

| 项 | 内容 |
| --- | --- |
| 榜单 | 成绩数组按分数降序，上限 100 条；字段 `name/score/level/levelName/accuracy/combo/at` |
| 最佳 | `{ [levelId]: {score, accuracy, at} }`，驱动难度卡「最佳」角标 |
| 昵称 | 当前玩家名 |
| 素材目录 | FSA handle（backview 专用记录） |

榜单是**纯本地**：该站无后端，不做跨设备排名。分享靠「生成战绩图」用 Canvas 画 720×960 PNG 下载，不接任何上传接口。

## 与主站 / studio 的接线

- 主站导航**无**本域入口（桌面 `<nav>` 与 `.mobile-menu` 外链已移除）；唯一外层入口＝工作台侧栏「游戏中心」frame 项。
- studio `WORKSPACES` 加 `id:"game"`、`label:"游戏中心"`、`type:"frame"`、`url: "../game/index.html?v=<game版本>&host=studio"`（版本串随 `game/index.html` 自身、同 publish/stocks 口径，不绑 studio `VERSION`），并在 `studio/index.html` 补 `icon-trophy` symbol。game 改动发新版时，`index.html` 的 `?v=` 与 `studio.js` 这条 URL 一起跟。
- 页面读 `?host=studio` 隐藏「返回首页」链接（hub 与游戏屏皆隐藏，游戏内改用「返回大厅」回 hub），避免 iframe 内套壳回跳。
- studio 版本串一处改动要跟着 5 处走：`studio.js` 的 `VERSION`、`index.html` 内联 `currentVersion` 守卫、css/js 引用、以及主站两处 `studio/index.html?v=`。

## 已知边界

- 地狱难度要 10 个候选，**可出题人数 < 10 时该卡自动禁用**并显示「素材不足」，不做「候选数偷偷变少」的降级。
- 素材加载失败只让当前这张图显示占位块，不中断整局；`onerror` 里清空 `src` 防止反复触发。
- 真人网红素材属个人本地娱乐用途；公开部署需自行处理肖像权与图片来源，本域不代为规避。
- 一次性脚本（批量转图、生成 `index.json`）放 `_scratch/`，不要留在 `game/`。
