# 音色库（voices/）

> 域记忆。AGENTS.md 路由到此，再进 `voices/assets/*.js` 头注释。键位见 `docs/keys.md`。页面骨架/workshop 同款机制先读 `docs/studio.md`「图片工坊域」。

## 定位
「能用哪个声音」的收拢页：卡＝一个音色，试听出多版样本、定一条正式样本，落自己的存储根（vroot: 域）。配置与画布语音同源——**本页只读 API 配置，增改仍去 设置→API 设置**（硬边界：不另存一套）。

## 组成
`index.html` + `voice-card-data.js`（纯逻辑，可 node require）+ `voice-tts.js`（协议层）+ `voices.js`（视图）+ `voices.css`（同 story 浅色 token，禁紫）。载 story-fs（vroot: 域）+ task-jobs（`module:"voice"`）；**不载画布补丁**——voice-api-patch 靠劫持 bundle fetch 生效，独立页用不上，协议层自抄三协议 body/解析（改协议要两边对）。

## 卡模型（对照 workshop）
- 字段：`group/title/voiceId/sampleText/profileId/model/speed·vol·pitch·sampleRate(空串=协议默认)/clone/refs[{name,rid,size}]/clips[{file,status,saved,format,params,text快照}]/starred/status/jobIds`；状态机与槽语义同工坊（done 移槽磁盘留、槽删空且 failed/stopped 回落 draft）。
- **每槽快照当次 `text`**（详情可回看/「用这词」写回，同工坊 per-slot prompt 口径）。
- 首版自动 `starred`（正式样本），详情弹层可换标/取消；改标即重写 `音色.md`。
- 弹层四件：试听文本（新建卡先开音色选择）、音色选择（预设/端点列表/手输三 tab）、试听详情（逐段 `<audio>` + 星标 + 下载/存盘/用这词）、页内确认（删卡/删槽禁原生 confirm）。

## 音色候选
- 预设＝画布 inspector 同款 18 条 MiniMax 中文系统音色（`PRESET_VOICES` 硬编码，两处要同步）。
- 端点列表＝`listRemoteVoices()`：只覆盖 elevenlabs/OpenAI 风格 `/voices`（**MiniMax 无列点端点**，探不到静默空表回落预设）。
- 手输＝任意 ID 原样送当前协议；协议间音色名互不通用，voice-tts 按协议格式校验、不合规则回落该协议默认音色（Gemini `Kore`/OpenAI `alloy`）。

## 合成（voice-tts.js）
- 配置读画布语音 profile 键的 `{activeId,profiles[]}`（键位见 keys.md）；云雾卡 Key 留空回退图片 API 云雾 Key（两级 localStorage 兜底，拿不到 bundle 运行时 store——独立 frame 无 `window.Jh`）。
- 协议序按模型名：gemini→`[Gemini,MiniMax,OpenAI]`、eleven→`[OpenAI,…]`、minimax/speech-/hailuo→`[MiniMax,OpenAI]`、其余全试。MiniMax＝`POST <root>/t2a_v2`（hex，openlux 网关走 `/minimax/v1/t2a_v2` 候选）；Gemini＝`<origin>/v1beta/models/<m>:generateContent`（inlineData/base64，兼容网关信封）；OpenAI＝`POST <root>/audio/speech`（二进制）。
- CORS 失败回退本机 `/__textapi/proxy?url=`；两条路都败 throw 中文。裸 PCM 补 WAV 头（24k 单声道）；返回内存 Blob（无远端 url）。
- `synthesize()` 带 `signal`：卡上停止＝ctrl.abort＋台账 `requestStop`；心跳 2s 仅本页 running 时跑。

## 落盘与台账
- `<vroot:sub>/音色/<分组>/<卡id>/voice-N.<fmt> + 音色.md`；`sub=effectiveSubdir("voices")` 必读勿硬编码；同卡重跑 `nextClipName` 取下一空名。未授根＝照常试听、仅页内播放+下载。
- 每次试听＝台账一行（`module:"voice", work=card.id, segNo=槽号`）；tasks 队列页筛选含「音色库」。
- 参考音频（克隆留档）blob 落 IndexedDB `manshiguang-voice-refs`（LS 只存 `{name,rid}`，boot 回填＋孤儿清扫）；**期2 再接克隆合成**——当前 `clone` 只是标记，MiniMax 克隆需先传 file_id，未接。

## 坑
- 独立 frame 里 `showDirectoryPicker` 只在同源本帧点击栈内能弹（同 workshop：不在 story-fs HOST 名单，走本帧直弹；别委托顶层，postMessage 回调里必被拒）。
- `storage` 事件热更语音配置键时**重读 profiles 并回落失效选择**，卡上 `profileId=""` ＝跟随启用卡（不是「未配置」）。
- 试听文本框持久化在**弹层内常驻节点**，卡上只按钮预览首行——直接放卡里会在整卡 `patchCard` 重挂时丢焦点与草稿（工坊同款教训）。
