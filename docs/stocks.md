# 股票分析（stocks/）

> 域记忆。AGENTS.md 路由到这里，再进 `stocks/assets/stocks-data.js`、`stocks-chart.js`、`stocks.js` 头注释。键位见 `docs/keys.md`。

## 定位
工作台第 13 个 tab。只读腾讯公开行情的**看盘+整理工具**，不是交易系统：不下单、不接任何券商/账户、不存密钥；行情只在页面可见时拉、不落地（LS 只存自选列表与上次周期/副图）。AI 解读＝把本页已有数字喂用户自己配置的文本模型（复用 story-gen 通道，见 docs/story.md），输出页脚固定「不构成投资建议」。

## 分区（页内子 tab，非 studio 层）
顶栏下一排 `#viewTabs`：`行情分析`（默认，左自选+K线+AI 主区 `#stkBody`）｜`指数分析`｜`热门股票`｜`热门ETF`｜`热门信息`（后四者共用发现区 `#rankView`，与 `#stkBody` 互斥 hidden）。当前分区存 LS；报价轮询只在行情分析分区跑。榜单行点击＝`switchView("quote")+openStock()` 跳回看盘；切回行情分析时 canvas 重绘（分区隐藏期间无尺寸），`current`/`watch` 皆空则重开第一只自选。

| 分区 | 数据 | 排序 |
| --- | --- | --- |
| 指数分析 | 腾讯 qt 固定 10 指数池（含恒生 `r_hkHSI`） | 前端：涨跌幅/成交额 |
| 热门ETF | 腾讯 qt 固定 26 ETF 池（人工整理宽基+行业活跃） | 前端：涨跌幅/成交额/规模 |
| 次日潜力 | 新浪全市场榜初筛 → 腾讯日K 复核打分（见「选股」节） | 得分（前端算） |
| 热门股票 | 新浪 `Market_Center.getHQNodeData`（沪深京全市场，30 行） | 接口：涨幅/成交额/换手 |
| 热门信息 | 东财 `np-listapi` 要闻列（标题+摘要，外链新窗口） | 分页「换一批」 |

## 选股（次日潜力分区，`runPicks`/`pkScore`）
全前端流水线，点「开始选股」触发（~15s）：新浪 `amount` 榜 **16 页 × num=50** 拿 800 只活跃池 → 快照预筛（非 ST/退/次新、非停牌、成交额≥2亿、价≥2元、涨幅∈(1%,涨停]、换手甜区）取 180 → `fetchKlineBatch(sym,"day",70)` 并发 6 复核 → `pkScore` 打分取 top50，结果 `{date,at,rows,stats}` 按日归档 LS（键 `:picks`＝近 5 个交易日数组，新→旧同日期覆盖；顶部 `pk-days` 日期条切换查看，兼容旧单对象）。
- 打分项（0~100）：多头排列 C>MA5>MA10 且 MA20 上行(20)／放量 vol≥1.5×MA5量(15)／距60日高≤3%且放量(15)／MACD dif>dea 且 hist 连升(15)／RSI14∈[50,75](10)／3日累涨<8%(10)／换手甜区(5)／首板(10)；上影过长（收位<0.5）扣 8。
- 硬剔除：涨停按板块阈值（主板 9.8 / 创科 19.6 / 北交 29.5，`pkLimitPct`）；**当日+昨日均触板＝连板剔除**；bar<60＝次新剔除；3日累涨≥25%、RSI>85 剔除。
- 总结卡片：漏斗四级计数、上涨占比/涨停数/连板剔除数、入选信号聚类计数、前 3 名一句理由（`pkReason`）；「AI 深度总结」复用 story-gen 通道喂压缩事实，未配 API 只 toast 中文。
- UI 定位是**技术面概率打分**，页脚固定「不构成投资建议」；不宣称回测胜率。

## 组成
| 件 | 要点 |
| --- | --- |
| `index.html` | 整页顶栏（`ws-top`）+ 子 tab 导航（`stk-nav`/`#viewTabs`）+ 行情分析（左自选栏｜右行情区）+ 发现区（`#rankView`：排序 tabs/列表/换一批）。守卫 `currentVersion` 与 studio.js 注册的 `?v=` 一致 |
| `assets/stocks-data.js` | 数据层 `__MS_STOCKS__`（无 DOM）：`normCode`、`fetchQuotes`、`fetchKline`、`fetchKlineBatch`、`fetchMinute`、`suggest`、`fetchRank`、`fetchNews`、指标纯函数 `sma/ema/macd/rsi` |
| `assets/stocks-chart.js` | 图表层 `__MS_STOCKS_CHART__`：canvas K线/分时/量能/MACD/RSI，`createChart(canvas)` → `setData/onRead/setOpt`。指标读 `__MS_STOCKS__`，勿重复实现 |
| `assets/stocks.js` | 视图层：子 tab 分区切换、自选 CRUD、15s 轮询（`visibilitychange` 暂停，仅行情分析分区）、报价头、周期/副图切换、榜单/新闻渲染、AI 解读 |
| `assets/stocks.css` | 同 publish 浅色 token（禁紫、无特效）；`.stk-*`/`.sh-*`/`.sr-*` 自有类 |

## 数据源（腾讯公开接口，均实测；跨域靠 `Access-Control-Allow-Origin: *`，fetch 直连即可，不过 /__textapi/）
| 用途 | 端点 | 取数要点 |
| --- | --- | --- |
| 批量实时报价 | `qt.gtimg.cn/q=sh600519,...` | **GBK**：`arrayBuffer` + `TextDecoder("gbk")`。`v_<sym>="…"` 行，字段 `~` 分隔；下标 1名称 3现价 4昨收 5今开 6量(手) 30时刻 31涨跌 32涨跌% 33高 34低 37额(万) 38换手% 39PE 43振幅 44总市值(亿) 46PB。指数缺 PE/PB 属正常 |
| 日/周K（前复权） | `web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=CODE,day,,,N,qfq` | 键 `qfqday`/`qfqweek`，行 `[日期,开,收,高,低,量]`（注意收在第 3 位，非 OHLC 顺序） |
| 月K（不复权） | `…/appstock/app/kline/kline?param=CODE,month,,,N` | 键 `month`。**别用 qfqmonth——早年复权因子出负价** |
| 分钟K | `ifzq.gtimg.cn/appstock/app/kline/mkline?param=CODE,m60,,,N`（无 `web.` 前缀，带 `web.` 会 301） | 键 `m60`，行首 `YYYYMMDDHHMM`，另给 `prec` 昨收 |
| 分时 | `web.ifzq.gtimg.cn/appstock/app/minute/query?code=CODE` | `data[CODE].data.data`＝`"0930 价 量 额"` 串；`qt` 里取昨收 |
| 代码联想 | `smartbox.gtimg.cn/s3/?v=2&t=all&q=…` | **无 CORS**，但响应是 JS 赋值 `v_hint="sh~600519~…"` → 用 `<script src>` 执行后读全局；`\uXXXX` 转义使其对 GBK 免疫。`N`=无结果 |
| A股全市场榜 | `vip.stock.finance.sina.com.cn/…json_v2.php/Market_Center.getHQNodeData?page&num&sort&asc=0&node=hs_a` | **CORS `*`、返回已是转义 JSON**（直接 `JSON.parse`）；`sort`＝`changepercent`/`amount`/`turnoverratio`。字段 `symbol/name/trade/ticktime/per/pb/mktcap`。**`node=etf`/`bk`/`fund`＝空数组** |
| 要闻列表 | `np-listapi.eastmoney.com/comm/web/getNewsByColumns?client=web&biz=web_news_col&column=350&order=1&page_index&page_size&req_trace=<ms>` | **`req_trace` 必带**（缺了报「Required String parameter」）；字段 `title/summary/showTime/mediaName/uniqueUrl` |

## 坑
- **报价解码只认 GBK**：`TextDecoder("gbk")` 在老浏览器会抛，转中文错误，别退成 latin1 乱码。
- **smartbox 用 script JSONP**：全局 `v_hint` 取完即删；`onload`/`onerror`/超时三路都要清 `script` 标签，重复触发用 `done` 标志挡住。
- **红涨绿跌**：`.is-up`＝`--danger`、`.is-down`＝`--success`（A股惯例，刻意与语义色相反；canvas 内同色值）。
- **DPR 必做**（仓库首个自绘 DPR 页面）：`canvas.width = clientWidth * devicePixelRatio` + `setTransform(dpr,…)`，CSS 尺寸不变；否则高分屏线糊。`draw()` 每次重算，窗口 resize 挂重绘。
- **空数据≠成功**：`fetchQuotes` 有码无行 throw「代码可能不存在或已退市」；失败时**保留上次数值**不清空（只 toast）。
- **休市/无效代码**：K线与分时而空 throw 中文进 `.chart-tip`（canvas 上覆盖层，pointer-events:none）。
- 轮询 `setInterval` 15s 且首行判 `document.hidden`；`beforeunload` 清表。iframe 卸载靠 studio 保留 frame，切走不销毁。
- **东财 EdgeOne 拦 Referer**：带 `Referer` 的请求回 `567`（curl 逐头隔离实证；只带 Origin 或只带 UA 都 200）。浏览器默认会发 origin Referer → `fetch` 必须 `referrerPolicy:"no-referrer"`，否则必挂。
- **指数/ETF 榜用固定人工池**（`INDEX_POOL`/`ETF_POOL`，改代码即改池）：腾讯 `proxy.finance.qq.com/cgi` 的榜单接口无 CORS、东财 `push2` 本机 TLS 直接被断（`schannel ... missing close_notify`），新浪没有 ETF 节点 → 没有 CORS 友好的全市场 ETF 榜，宁可用可核对的固定池。
- 榜单分区**不复用**报价轮询（进分区单次拉取，刷新钮重拉）；`rankIndex` 的恒生符号带 `r_` 前缀，列表展示与跳转前 `replace(/^r_/,"")`。
- **`web.ifzq` 浏览器直连偶被掐**（本机代理拦截，curl 同 UA 正常；症状＝fetch 十几 ms 即 `TypeError`，同 IP 下 `qt.gtimg.cn` 仍 200）：`getJsonK` 把 `://web.ifzq.` 替成 `://ifzq.` 裸域重试（同数据、CORS `*` 实测）。选股 `fetchKlineBatch` 再叠退避重试 + 首批失败率≥60% 早停（`failFast`，防封禁下空耗）。
- **新浪榜 `num=100` 间歇缺 CORS 头**（curl 同 UA 反复测：num≤60 稳定、100 时好时坏）→ 选股按 **16 页 × num=50** 拉 800 只池，非 100。
