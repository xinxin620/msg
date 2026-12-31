# 音色库（voices/）

> 域记忆。AGENTS.md 路由到此，再进 `voices/assets/*.js` 头注释。键位见 `docs/keys.md`。页面骨架/workshop 同款机制先读 `docs/studio.md`「图片工坊域」。

## 定位
「能用哪个声音」的收拢页：**项目（group 升级）→ 卡＝一个人/一个音色**，persona（性别·年龄·气质）喂 AI 音色设计，试听出多版样本、定一条正式样本，落自己的存储根（vroot: 域）。配置与画布语音同源——**本页只读 API 配置，增改仍去 设置→API 设置**（硬边界：不另存一套）。

## 组成
`index.html` + `voice-card-data.js`（纯逻辑，可 node require）+ `voice-tts.js`（API 协议层）+ `voices.js`（视图）+ `voices.css`（同 story 浅色 token，禁紫）。
载 story-fs（vroot: 域）+ task-jobs（`module:"voice"`）；ComfyUI 后端复用 workshop 同款层 comfy-workflow/comfy-pool/story-img（位序硬约束：前两件早于 story-img）；工作流下拉只列原始勾选流，本期不接音频虚拟模板（不载 wf-templates/wf-select）。
**不载画布补丁**——voice-api-patch 靠劫持 bundle fetch 生效，独立页用不上，协议层自抄三协议 body/解析（改协议要两边对）。

## 项目模型（group 升级）
- `group`＝项目名；项目登记表（键见 keys.md）`[{name,createdAt}]`（≤40）。项目条＝全部 ∪ 登记 ∪ 未归类，空壳项目也占位。
- 「＋项目」建空壳（选中后新卡自动归入）；项目药丸右键菜单＝重命名（同步改卡 `group`，磁盘旧目录保留）/ 删登记（卡移入未归类，不删卡）。
- 弹层走页内 `askInput`/`confirmModal`（iframe 内原生 prompt/confirm 被静默吞，见硬边界）。

## 卡模型（对照 workshop）
- 字段：`group/title/voiceId/sampleText/profileId/model/backend(api|comfy)/workflowPath/edits/offGroups/offSeeded/auth`
  `＋speed·vol·pitch·sampleRate(空串=协议默认)/emotion/persona{gender·age·temperament·note}/design·clone/refs[{name,rid,size}]`
  `＋clips[{file,status,saved,format,params含emotion·text快照}]/starred/status/jobIds`；状态机与槽语义同工坊（done 移槽磁盘留、槽删空且 failed/stopped 回落 draft）。
- **persona**＝人物设定（性别/年龄/气质/补充），`designPrompt()` 拼成 voice_design 描述（两处同源防漂移）；弹层常驻节点编辑（防 patchCard 重挂丢焦点，同试听文本教训）。
- **emotion**＝默认语气（MiniMax `voice_setting.emotion`，实测 openlux 网关透传；其他协议忽略）。
- **每槽快照当次 `text`**（详情可回看/「用这词」写回，同工坊 per-slot prompt 口径）。
- 首版自动 `starred`（正式样本），详情弹层可换标/取消；改标即重写 `音色.md`。
- 弹层四件：试听文本（新建卡先开音色选择）、音色选择（预设/AI 设计/端点列表/手输四 tab）、试听详情（逐段 `<audio>` + 星标 + 下载/存盘/用这词）、页内确认（删卡/删槽禁原生 confirm）。

## 音色候选
- 预设 tab 按网关切表：MiniMax＝画布 inspector 同款 18 条（`PRESET_VOICES` 硬编码，两处要同步）；千问＝`assets/qwen-voices.json`
  （平台文档同源：各模型系统音色 + 3.0 系列 597 条基础音色，ID＝`<模型名>-<后缀>`；生成脚本思路见 git log）。
- **AI 设计**＝`designVoice()`（MiniMax `/voice_design`）：文字描述→新 voice_id+预览音，卡上标 `design`＋「AI 定制」徽。台账 `segNo:-1, backend:"voice_design"`。
- 端点列表＝`listRemoteVoices()`：只覆盖 elevenlabs/OpenAI 风格 `/voices`（**MiniMax 无列点端点**，探不到静默空表回落预设；实测 openlux 网关亦无 `/voices` 路由＝云雾上 ElevenLabs 只能手输）。
- 云雾（openlux）造音色：`MiniMax-Voice-Design` 路由已通、令牌未勾选时 403（控制台勾上即用，页面零改动）；`kling-custom-voices` 无可见路由，未接。
- 手输＝任意 ID 原样送当前协议；协议间音色名互不通用，voice-tts 按协议格式校验、不合规则回落该协议默认音色（Gemini `Kore`/OpenAI `alloy`）。

## ComfyUI 后端（card.backend="comfy"）
- 管道唯一在 story-img：`comfyAudioWorkflows`（勾选流里判「出音频」：SaveAudio 族/类名含音频格式词+sink 动词，剔视频末端；读败保留）＋`generateAudioComfy`（钉机→读盘→注入→提交→轮询→取 `collectOutputs().audios[0]`，返回含 `format/comfySource/promptInjected/refNoSlot/refDropped`）。机制属主 `docs/canvas-comfy.md`/`docs/story-image.md`。
- 试听词＝工作流文本槽（injectPrompt）；**无文本槽＋带参考音频＝合法**（纯转换流），吞 throw 只告警；无槽没参考仍报错。参考音频＝卡上 refs 带 blob 者逐张走 `/__comfy/upload/image`（字段名 image）→`applyRefAudios`（不轮转复用）；无音频槽只告警不拦。
- 参数弹层＝分组开关＋扁平字段覆写（`card.edits`，只对本卡；「清除覆写」不动关组）；换流即清 edits/offGroups/offSeeded。**seed 钉死＝再试字节相同**，弹层 seed 带「随机」钮。`offSeeded` 必须持久（重启丢了空 offGroups 会错误救活静音组）。
- voiceId 在 comfy 下降为备注（写 音色.md，不删字段不拦试听）；「存后删输出目录原件」全局开关（键见 keys.md，同工坊）。池配置只读画布 comfyui 键（见 keys.md），勾选/换机去画布。

## 合成（voice-tts.js，API 后端）
- 配置读画布语音 profile 键的 `{activeId,profiles[]}`（键位见 keys.md）；云雾卡 Key 留空回退图片 API 云雾 Key（两级 localStorage 兜底，拿不到 bundle 运行时 store——独立 frame 无 `window.Jh`）。
- 协议序按模型名：gemini→`[Gemini,MiniMax,OpenAI]`、eleven→`[OpenAI,…]`、minimax/speech-/hailuo→`[MiniMax,OpenAI]`、qwen-audio/qwen-tts/cosyvoice→`[Qwen,OpenAI]`、其余全试。
- MiniMax＝`POST <root>/t2a_v2`（hex，openlux 网关走 `/minimax/v1/t2a_v2` 候选）；Gemini＝`<origin>/v1beta/models/<m>:generateContent`（inlineData/base64，兼容网关信封）；OpenAI＝`POST <root>/audio/speech`（二进制）。
- Qwen（千问AI平台 Token Plan，实测 2026-12-31 出音）：正门＝`POST <origin>/api/v1/services/audio/tts/SpeechSynthesizer`
  （body `{model, input:{text,voice,format,sample_rate,rate,pitch,volume,instruction}}`，响应 `output.audio.url`＝OSS 时效链接，跨域走本机转发下载）；
  `chat/completions` 挂 TTS 是歧途（voice 一律 invalid）。映射：speed→rate(0.5~2)、vol×50→volume、半音 pitch→倍率 `1+p/24`、emotion→`instruction`。
- **instruction＝千问的语气/角色/方言自由指令**（卡上「指令」框，`card.instruction`）：自然语言一句（实测「缓慢低沉老年男声」同句 output_tokens 34→83）。
  上限 100 字符（汉字计 2，voice-tts 按权重截断）；填了它就不套 emotion 枚举。仅 Qwen 协议读它。
- **造新音色 ID 在 Token Plan 上不可行**（文档称 qwen-audio 支持复刻/设计，实为百炼按量的 `qwen-voice-enrollment`）：
  套餐 key `/compatible-mode/v1/models` 仅 25 个模型（音频＝tts-plus/realtime-plus/asr-flash，无注册类）；create_voice 9 模型名×6 路径全 404，百炼网关 `dashscope.aliyuncs.com` 拿 sk-sp＝401。
  真造需按量 sk- key（北京地域）。文本内嵌 `[gasp]` 类标签：token 数随标签浮动但同标签复跑方差更大（66/56），**不可复现，不接**。
- CORS 失败回退本机 `/__textapi/proxy?url=`；两条路都败 throw 中文。裸 PCM 补 WAV 头（24k 单声道）；返回内存 Blob（无远端 url）。
- `synthesize()` 带 `signal`：卡上停止＝ctrl.abort＋台账 `requestStop`；心跳 2s 仅本页 running 时跑。

## 落盘与台账
- `<vroot:sub>/音色/<分组>/<卡id>/voice-N.<fmt> + 音色.md`；`sub=effectiveSubdir("voices")` 必读勿硬编码；同卡重跑 `nextClipName` 取下一空名。未授根＝照常试听、仅页内播放+下载。
- 每次试听＝台账一行（`module:"voice", work=card.id, segNo=槽号`）；tasks 队列页筛选含「音色库」。
- 参考音频（克隆留档）blob 落 IndexedDB `manshiguang-voice-refs`（LS 只存 `{name,rid}`，boot 回填＋孤儿清扫）；`clone` 仍是留档标记——MiniMax 克隆需先传 file_id（openlux 未转发上传端点）＋开通 Voice-Clone 模型，未接。

## 坑
- 独立 frame 里 `showDirectoryPicker` 只在同源本帧点击栈内能弹（同 workshop：不在 story-fs HOST 名单，走本帧直弹；别委托顶层，postMessage 回调里必被拒）。
- `storage` 事件热更语音配置键时**重读 profiles 并回落失效选择**，卡上 `profileId=""` ＝跟随启用卡（不是「未配置」）。
- 试听文本框持久化在**弹层内常驻节点**，卡上只按钮预览首行——直接放卡里会在整卡 `patchCard` 重挂时丢焦点与草稿（工坊同款教训）。
