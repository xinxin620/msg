# 验收 · 导演台存储根模型

入口：`story/index.html`、数字人页、设置→常用。机制与 token 前缀见 docs/story.md，键位见 docs/keys.md。

19a0. 一级根目录模型：story-fs 有 `bridge:root` 记录 + `root:<相对路径>` token。
    - 未授权根时零回归：`hasRoot()=false` 时 `boot()` 对账整段跳过、所有旧 `webdir:` 卡读写逐字节不变、`root:` token 无记录时报「尚未授权根目录…」中文引导不静默。
    - 已授权根时 `boot()` 自动 `reconcileProjects()`：仅把 `isSameEntry(根\导演台\<卡名>)` 命中且该文件夹含 `剧集/` 的旧卡并轨成 `root:导演台/<名>`（不搬文件、删旧 token、toast 报并入名单）；对不上/缺 `剧集/` 一律保留旧句柄（双轨可继续用），二次跑幂等。
    - `removeProject`/`renameProject` 对 `root:` 只动注册表不碰 `bridge:root`；`duplicateProject` 对 `root:` 拒绝并说明「一文件夹一卡」。画布链与 `server.py` 零改动。冒烟 `_scratch/story-fs-root.test.js`。
19a0a-b. 容器即根塌陷：授权目录名==层名（导演台/数字人）时不再套子层——根记录快照 `subdir=""`，项目/作品直接落根下；设置卡回显无 `\导演台` 尾巴、hint 变塌陷版；根选父目录（如 漫时光）仍落 `根\导演台\<名>`。boot/换根后旧形态 `root:导演台/<名>` 卡幂等 prune 到 `root:<名>`（物理不搬），套娃残留（`root:导演台` 卡与空 `<名>` 卡）自动清除，无重复/死卡。
19a0b. 免弹框新建：导演台已授根后点「添加项目」=填名→根下建文件夹→挂卡，全程零系统目录框；未授根时第一次点击直接弹根授权（picker 必须是 handler 首个 await——confirm/prompt 前置会消耗手势激活），第二次点击才建项目。
    - 项目名过滤 Windows 非法字符，同名卡复用定位不建二卡。
    - 数字人已授根时作品落「根目录\数字人」（根名＝数字人时塌陷＝直接落根下），页内**无**换根按钮（唯一入口＝设置→常用，回显提示去向）；存储下拉仅当存在旧 `webdir:` 项目卡时出现（双轨读旧作品），无旧卡整行只剩回显；未授根保持旧流程零回归（「授权根目录」按钮仍在页内）。
19a0c. 三条独立根：导演台根 `bridge:root`（`root:`）、数字人根 `bridge:motion`（`mroot:`）各自独立授权、互不影响，画布 `bridge:default` 第三家。
    - story-fs 根 API 全带 domain 参数（默认 story），按 token 前缀分流；数字人根内默认保留 `数字人/` 子层（塌陷＝根名==数字人时直接落根下）；旧 `webdir:` 卡恒带层（`motionPrefixFor` 单点分叉）。
    - 设置页「存储目录」三张对称独立卡（画布卡为 bundle 原生，补丁在其后注入导演台卡、数字人卡，同款结构、React 重渲染每帧复位顺序幂等）：各卡标题+授权徽标（未授权灰/已授权绿/需重授琥珀）+根路径+[选择/更换根目录]，直调 `pickRootDirectory(domain)`。
    - 仅设置整页出现（`html.ms-settings-page` 门，画布内弹窗与 `canvas/index.html` 都不加载本补丁=零变化）。数字人页：未授权显「授权根目录」、已授权不再提供换根入口（去设置→常用）；素材管理数字人源同时扫独立根与旧项目双轨。冒烟 story-fs-root + media-fsa。
