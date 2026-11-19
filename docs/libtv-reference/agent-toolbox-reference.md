# LibTV 工具箱参考手册

> 内容：画布上可用的全部工具、职责分类、核心入参字段与枚举值、契约陷阱。
> 说明：字段清单按工具契约复述，不含系统指令原文。
> 关联：`docs/agent-concurrency-and-sync.md`（并行规则与画布感知）

---

## 一、按职责分九类

| 类别 | 工具 | 一句话职责 |
|---|---|---|
| **节点创建（不跑）** | `create_image_node` / `create_video_node` / `create_audio_node` | 把生成参数写到空节点上，**不扣费** |
| **节点修改（不跑）** | `update_image_node` / `update_video_node` / `update_audio_node` | 改已有节点的参数，节点退回**已创建** |
| **节点运行** | `run_node` | 提交生成、**扣费**；按节点当前状态执行 |
| **画布查询** | `get_node_details` / `search_canvas_nodes` | 读节点内容与定位节点 |
| **画布自查（只读，不建节点）** | `view_image` / `frame_grid` / `analyze_video` / `analyze_audio` / `extract_video_frames` | 我自己"看"素材拿判断依据 |
| **音视频派生** | `extract_audio` / `edit_audio` / `edit_video_v4` / `composite_video` | 从已有产物分离、剪辑、合成 |
| **3D 编排** | `director_apply` | 摆场景、放角色、排相机、录动作轨迹 |
| **资产库** | `save_asset` / `search_asset` | 存入/检索跨画布复用的素材 |
| **账本与流程** | `write_file_v2` / `read_file_v2` / `list_dir_v2` ／ `task_create_v2` / `task_list_v2` / `task_read_v2` / `task_update_v2` ／ `Skill` / `skill_file` / `skill_assistant` ／ `ask_human` / `recall_memory` / `libtv_grounded_search` | 落账、立任务、加载技能、向用户提问、取历史、联网检索 |

### 核心概念：创建 ≠ 运行

| 动作 | 工具 | 扣费 | 产物 |
|---|---|---|---|
| 建节点、写参数 | `create_*_node` | ❌ 不扣费 | 空节点，停在**已创建** |
| 跑生成 | `run_node` | ✅ 扣费 | 有 output，变**已生效** |

两者不是同一状态。这是"先铺一批节点给你审、审完再跑"这套流程的技术基础。

---

## 二、`create_image_node` 字段清单

| 字段 | 必选 | 类型/枚举 | 契约要点 |
|---|---|---|---|
| `prompt` | ✅ | 文本 | 图像内容。被引用的 key 必须以 `{{node_key}}` 出现 |
| `title` | ✅ | 短标题 | 节点显示名 |
| `tag` | ✅ | `character` / `scene` / `prop` / `keyframe` | 图像类别，四选一 |
| `ai_model` | ⬜ | 12 个显示名，见下 | 只有用户**明确点名**才填 |
| `aspect_ratio` | ⬜ | 比例 token | 请求或 Skill 里出现过比例/朝向词就填；**不传像素尺寸** |
| `quality_spec` | ⬜ | 自然语言 + 所指维度 | 见下方三条细则 |
| `prompt_template` | ⬜ | 13 个枚举，见下 | 效果/预设（斜杠玩法） |
| `reference_nodes` | ⬜ | node_key 数组 | **每个 key 都必须在 prompt 里以 `{{}}` 出现**，顺序与 prompt 一致 |
| `model_confirmation` | ⬜ | `{chosen: <显示名>}` | 仅在"用户选的模型 vs ai_model 不匹配"时用来消歧 |

### `ai_model` 可选值（12）

`Lib Image`、`Lib Image 2.5 Pro`、`Lib Image 2.5 Fast`、`General image Pro`、`General image V2`、`LibNano Pro`、`LibNano 2`、`Midjourney V8.2`、`Midjourney V8.1`、`Midjourney V7`、`Midjourney Niji7`、`Seedream 5.0 Pro`

> `LibNano Pro` / `LibNano 2` 是 `General image Pro` / `General image V2` 的旧名，仍接受但优先用新名。

### `prompt_template` 可选值（13）

| 值 | 用途 |
|---|---|
| `portrait_texture_adjustment` | 写实人像摄影质感调整 |
| `multi_camera_grid_9` | 多机位 9 宫格 |
| `story_beat_grid_4` | 4 格故事节拍 |
| `character_face_turnaround_3view` | 角色面部三视 |
| `character_turnaround_3view` | 角色三视 ← 本项目两张刺客图用的就是这个 |
| `product_turnaround_3view` | 产品三视 |
| `scene_turnaround_3view` | 场景三视 |
| `continuous_storyboard_grid_25` | 25 格连续分镜 |
| `cinematic_lighting_correction` | 电影打光校正 |
| `style_display_board` | 风格展示板 |
| `storyboard_panel` | 单格分镜 |
| `frame_prediction_plus_3s` | 预测 3 秒后画面 |
| `frame_prediction_minus_5s` | 反推 5 秒前画面 |

### `quality_spec` 三条细则

1. **裸值不行**——`1K` 单独写有歧义（哪个维度？），必须写成 `resolution 1K`
2. **"标准/普通" = medium**，要写成 `medium quality`，**不能**写成 high
3. **比例不放这里**——用 `aspect_ratio` 字段

> 补充：用户说"自动/默认"这句本身也算一项要求，要写进去，不能因为看起来像默认值就留空。

---

## 三、`create_video_node` 字段清单

| 字段 | 必选 | 类型/枚举 | 契约要点 |
|---|---|---|---|
| `prompt` | ✅ | 文本 | 台词/旁白**逐字原文**，即使其余部分换语言也不翻译 |
| `reference_nodes` | ✅ | node_key 数组 | 注意：**视频这里是必选**（图像是可选）。每个 key 都要在 prompt 里插桩 |
| `tag` | ⬜（语义必填） | 自由文本 | 常见 `character`/`scene`/`prop`/`source`/`process_product`/`final_product`；不确定就留空，**不编造** |
| `title` | ⬜ | 短标题 | — |
| `video_action_type` | ⬜ | `generate`（默认）/ `extend` / `repaint` | 三种操作语义差别很大，见下 |
| `ai_model` | ⬜ | 9 个值，见下 | 只有用户明确点名才设 |
| `duration_sec` | ⬜ | 整数秒，**范围按模型硬校验** | 超出范围**整个调用失败，什么都不生成、不返回 key** |
| `aspect_ratio` | ⬜ | `16:9` `9:16` `1:1` `4:3` `3:4` `21:9` `adaptive` | 不传像素尺寸 |
| `resolution` | ⬜ | `480p` `720p` `1080p` `4k` | 默认 720p。各模型差异见下 |
| `sound` | ⬜ | `on`（默认）/ `off` | **`off` 永久丢弃音轨**，见下方禁用清单 |
| `need_bgm` | ⬜ | bool，默认 false | BGM 在后期合成统一加，不在单镜 |
| `start_frame_image_node` | ⬜ | image node_key | 首帧锚，设了就必须插桩 |
| `end_frame_image_node` | ⬜ | image node_key | 尾帧锚，同上 |

### `ai_model` 可选值（9）

`Seedance 2.0`、`Seedance 2.0 Fast`、`Seedance 2.0 Mini`、`Seedance 2.5`、`Kling O3`、`Kling 3.0`、`Minimax H3`、`Wan 3.0`、`Wan 3.0 Prime`

### `duration_sec` 各模型范围（硬校验）

| 模型 | 允许秒数 |
|---|---|
| Seedance 2.5 | 4–30 |
| Wan 3.0 / Wan 3.0 Prime | 2–30 |
| Seedance 2.0 / 2.0 Fast / 2.0 Mini | 4–15 |
| Kling O3 / Kling 3.0 / Minimax H3 | 5–15 |

**定长算法**（不是"看画面够不够"，而是两部分求和）：

1. **全部台词按自然语速读完的时间** —— 这段已覆盖"说话时同时在发生的动作"
2. **每个无台词屏幕节拍的时间** —— 建立镜、转场、静默动作段

> 语速基准取**台词本身的语言**，不是 prompt 书写的语言。估不准就省略或传 -1 让后端自选。
> 不要把用户要的时长压到模型上限以下。

### `resolution` 的模型差异

| 模型 | 说明 |
|---|---|
| 通用 | 默认 720p，用户明确指定才改 |
| Kling O3 / Kling 3.0 | 这里选的是**质量档**：≤720p → Standard，1080p → High Quality，4k → 4K |
| Seedance 2.0 Mini | 只有 480p / 720p，传更高会被压低 |

### `sound` 的四条禁用清单

**只有用户明确要求静音视频才设 `off`**，且全部镜头一致。以下四种情况**绝不**设 off：

1. 该镜头没有台词（沉默 ≠ 要静音）
2. prompt 里写着"无背景音乐"（那是只要音乐、不是要静音）
3. 它是后期合成的中间素材
4. 打算后期配音

> `off` 是**不可逆**的——永久丢弃音轨。

### `video_action_type` 三种语义

| 值 | 做什么 | 引用要求 | 被忽略的参数 |
|---|---|---|---|
| `generate` | 常规生成（默认，可省略） | 正常引用 | — |
| `extend` | 拉长已有视频 | reference_nodes 至少 1 个**视频节点**，可加角色/风格图；全部插桩 | `aspect_ratio`（结果继承源视频画幅）；须选支持的模型，或不指定由后端挑 |
| `repaint` | 保持同镜头，改画面**内容**：换人、换背景、加减物体、擦水印/硬字幕、改风格 | reference_nodes = **恰好 1 个视频**（被改的那个）+ 可选参考图；prompt 只陈述改动 | `duration_sec`、`aspect_ratio`、`sound` **全忽略**（保留源的镜头、运镜、长度、画幅、音轨）；**只有 Seedance 2.5 能 repaint** |

**repaint 的边界**：问"视频里哪段播什么、顺序如何、上面压了什么"——**那不是 repaint**，那是剪辑，走 `edit_video_v4`。

repaint 的 prompt 写法示例：`replace the man in {{v-a}} with the woman in {{i-b}}`

---

## 四、`create_audio_node` 字段清单

| 字段 | 必选 | 说明 |
|---|---|---|
| `prompt` | ✅ | 见下方三类分述 |
| `title` | ✅ | — |
| `type` | ✅ | `tts` / `music` / `sound_effect` |
| `ai_model` | ⬜ | **必须与 type 匹配**：tts / sound_effect → `Seed Audio`；music → `Mureka V8`。**不匹配直接报错** |
| `settings_spec` | ⬜ | 语言/采样率/格式/速度/音高/音量等，自然语言 + 所指维度 |
| `reference_nodes` | ⬜ | 引用已有节点 |

### 三类 prompt 的写法差异

| type | 写法要求 |
|---|---|
| `tts` | **同时写"要念的原话"和"用什么声音/语气念"**。例：`say it in the Monkey King's voice`。原话**逐字保留**，不改写、不翻译、不省略投递意图。一次调用即出该声音读该句 |
| `music` | 描述风格/情绪/乐器/时长。**给歌词 → 出完整歌曲带人声演唱**（唱法随 prompt 的 vocal style）；**不给歌词 → 纯器乐**。Mureka V8 不是"只能器乐" |
| `sound_effect` | **只用英文**描述声音本身：声源、动作、材质、环境、强度、时长。**不写台词、不写音乐风格** |

### `settings_spec` 写法示例

`language: English` ／ `sample rate 8k` ／ `output format mp3` ／ `speed 1.2`

> 用户说"用 auto / 默认"这句本身也算要求，要写进去，不能因为看起来像默认值就留空。

### `sound_effect` 的使用门槛

**只在用户明确要音效时建**。拿不准就用 `tts` 或 `music`，不要自行推断需要音效。

---

## 五、合成与剪辑（契约最容易踩坑的两个）

### 5.1 `composite_video`

拼接 + 叠轨。**不调生成模型、不扣费、不需要审批卡**。

| 字段 | 契约要点 |
|---|---|
| `video_list` | 源视频数组，**按列表顺序拼接**。每项可带 `start_position`（≥0 从头计，**负数从尾计**，如 `-5` = 末 5 秒）、`end_position`（出点，同源约定）。省略则从头/到尾。纯音频结果留空此项 |
| `audio_list` | 叠加音轨数组，**是叠加不是拼接**：每项有 `start_time`/`end_time` 落在**输出时间轴**上。`node_key` 必须是画布音频节点 key，**不能传 URL** |
| `video_volume` | 线性 0–1，1=原声、0=静音。**要去掉素材原声必须显式传 0，不传 ≠ 0** |
| `audio_volume` | 叠加轨电平 0–1，默认 1 |
| ⚠️ **不平滑水位** | 视频原声与所有叠加轨**线性相加**后由限幅器**把整体压下来**——素材不静音的话，你加的音乐/配音几乎听不见。**这是最常被误解的一条** |
| `aspect_ratio` | **默认不传**（跟随源）。只有用户明确要某种比例才设 |
| `resolution` | **默认不传**（跟随源）。指的是**短边**。可与 aspect_ratio 单独给其一，缺的那个跟随源 |
| `reuse_clip_node_key` | 复用画布上已有的「智能剪辑」节点当上游，避免堆积 智能剪辑2/3/4。通常由画布注入，不由模型手写。**只接受 data.type=video-clip 节点** |
| `output_format` | `mp4`(默认) / `mov` / `mp3` / `wav`。纯音频产物：留空 video_list + 设音频格式 |

### 5.2 `edit_video_v4`

多轨时间线成片，内部跑一个专用剪辑 Agent（它会自己探测、转录、检视素材）。简单剪辑几十秒，带字幕或叠加图形则几分钟。

| 字段 | 契约要点 |
|---|---|
| `brief` | 用户意图**原样传递**。**不替它预计算时间轴/布局/位置**，不加用户没说过的约束（**尤其是目标时长**） |
| `source_node_keys` | 素材节点，**必须都已渲染完成**；还在生成的会被拒。可为空（layout-only 影片）或通过 clip_node_key 精炼时 |
| `clip_node_key` | 回传同一部片继续打磨 → 画布保持**一个**「智能剪辑」节点 + 一个影片节点，**原地更新**。**省略 = 新建一部片**，即使源相同；换了源也可能还是同一部片 |
| `style_skill` | 技能在用时就要传（包括用户在 UI 里选的）。格式 `<namespace>/<key>` 或 `<namespace>/<key>/<version_id>`。**用户自撰的名字逐字照传**，namespace 与版本段都保留，不缩短不替换。没attached 就省略 |

**能力清单（能做）**：剪切/裁剪/组装；转场（淡入、叠化、擦除、到黑/白）；逐轨音量、淡变、语音下闪避；配音/BGM/音效轨（从已存在的音频节点，落在精确输出秒数）；字幕（静态、动画、逐词高亮）；画中画、分屏、全屏插图（圆形或圆角遮罩）；叠加图形（章节卡、关键词标签、标题、数字计数器）；纯排版影片（无素材，从 HTML 渲染文字与图形）；调色；输出尺寸与比例。

**能力边界（做不到）**：
- ❌ **不能生成任何素材**：新画面、新图、新配音、新音乐、新音效一律不行；它用的音频**必须已存在为节点**
- ❌ **不能 repaint 画面内容**：换脸换人、换背景、风格迁移、擦水印/硬字幕都不行——**只能遮盖或裁掉**

**返回**：影片节点、`clip_node_key`（供后续精炼）、以及引擎自行所做的调整说明。做不到的部分会在结果里写明。若画布上选中了某个 video-clip 节点，结果落回该节点。

### 5.3 `edit_audio`

| operation | 说明 |
|---|---|
| `clip` | 切一段（`start_sec`/`end_sec`）。**单段不受 15s 限制** |
| `segment` | 整轨自动切成 ≤15s 片段，**按歌词行与节拍对齐，绝不切断唱词**；纯器乐按节拍切 |
| `transition` | 淡入（头）+ 淡出（尾），`transition_duration` 默认 2 秒 |
| `volume` | `decibel` 改响度：0=不变、负=变小、**-60=全静音**、**+20≈5倍（上限）**。范围 [-60, 20] |

`clip` 的时间约定：`start_sec` ≥0 从头计、<0 从尾计（末 3 秒 = `-3`）；`end_sec` 省略或 ≤0 = 到结尾。

### 5.4 `extract_audio`

| mode | 说明 |
|---|---|
| `separate`（默认） | 整轨原样抽出，不做人声分离。立即返回完成的节点 |
| `vocals_only` | 只留人声。**等分离完成并返回 url** |
| `bgm_only` | 只留伴奏。**等分离完成并返回 url** |

`wait_for_result` 已废弃，无效果。

---

## 六、自查类（只读，不建节点）

### 6.1 `view_image`

| 字段 | 契约要点 |
|---|---|
| `node_keys` | **数组，1–6 个**，按给定顺序附图。**必填，传 null 会被拒** |
| `detail` | `normal`（长边 1024px，够看构图/角色/风格）/ `high`（1536px，看小字、手、脸） |
| `crop` | `[x0, y0, x1, y1]`，分数 0–1，放大每张图的该区域。用于小字/脸/手 |

**不支持视频节点。** 答案依赖图片实际内容时用它：验证生成结果、比对角色与风格一致性、读图中文字。

### 6.2 `frame_grid`

看视频帧，返回**一张带标签的网格图**（竖屏 6×5、横屏 5×6，最多 30 帧）+ 每帧一行真实文字（时间、帧号、该瞬间在说的话）。标签在帧下方，所以画面内文字不被遮挡。

| 用法 | 字段 |
|---|---|
| 整片概览 | 省略窗口 → 均匀一页 |
| 缩小范围 | `start_sec` / `end_sec` |
| 按台词定位 | `around` = **从转录里复制的短语**（不自己编）；不唯一时配 `occurrence`（1-based）；`padding_sec` 默认 0.3 |
| 精确时刻 | `at_sec`（单值出大图）。不等转录，但只有已转录过才有词标签 |
| 密度控制 | `every_sec`（每 N 秒一帧）/ `every_frame`（窗口内每帧，**最多 90 帧**） |
| 看硬切落点 | `shot_ends=true` → 每个硬切前最后一帧 + 窗口末帧。会解码整个窗口，长窗口较慢 |
| 翻页 | `page`（1-based） |
| **两视频对照** | `compare_video_node_key` → 同一时刻左本视频右对照视频，每页最多 12 对。**与 at_sec/every_sec 兼容，与 every_frame/around 不兼容** |

**报错会告诉你怎么修**：`AROUND_AMBIGUOUS` 列出所有出现位置（要传 occurrence）；`TOO_MANY_FRAMES` 告诉你缩多少窗口或放宽 every_sec。

附加信息：帧间隔 ≥1 秒时，若某帧与其后 0.2 秒的帧差异明显，会标 **"still changing"** —— 那里当时正有东西在动。

### 6.3 `analyze_video` / `analyze_audio`

| 工具 | 要点 |
|---|---|
| `analyze_video` | **只用于视频画布节点或直接视频 URL**（音频、图片、文档、网页都不行）。返回源结构 + 分段视觉分析。`segment_duration_hint`（5/10/15，默认 5）、`start_time`/`end_time`、`max_source_mb`（默认 500）、`max_clip_mb`（默认 60）、`remake_instruction`（可选，仅作需求上下文，结果仍只描述源视频） |
| `analyze_audio` | 转录语音，输出 `[start,end]文本` 秒级 cue（源自身时间轴）。空结果 = 无语音。`words=true` 出词级 `word@start-end`。带窗口 + words=true 时：跨窗口边的 cue 整条显示、词行标注有多少词落在窗口内、窗口内无语音段会列出。**词级时间戳不含标点**（留在 cue 文本里）。⚠️ **speech only**：不含节拍/BPM/律动，纯器乐音乐几乎不出 cue。⚠️ cue 的 [start,end] 是 ASR 语句跨度，可能含被 ASR 省掉的口误与填充词，**可能比它的词宽** |

### 6.4 `extract_video_frames`

抓最多两帧成图像节点，可作参考图或锚帧。

| 字段 | 契约要点 |
|---|---|
| `first_frame_index` | 从头**正数**：0 = 第一帧。**无上限**，`round(t * fps)` 可达任意 t |
| `last_frame_index` | 从尾**倒数**：0 = 最后一帧。`round((last_frame_offset - t) * fps)` 可达任意 t。**必须解析出比 first 更晚的时间戳**——两者交叉会双双塌到同一帧且**不报错**（静默陷阱） |
| `frames` | `first` / `last` / `both`（默认） |

fps 与 last_frame_offset 从 `analyze_video` 结果的 `source` 取。

---

## 七、`director_apply`（3D 编排控制台）

用于模拟 3D 场景：放角色、道具、背景、相机，并在时间轴上做动画。`capture` 出静帧合成锚点，`record` 出角色运动轨迹视频。

### 命令结构（`commands` 数组，按序作为一个事务执行）

`op` 枚举：`add_character` / `add_prop` / `add_camera` / `add_empty_object` / `add_group` / `update` / `remove` / `set_environment` / `set_duration` / `animate_character` / `animate_camera` / `capture` / `record` / `read`

`read` 是只读检视，不带其他字段，返回 scene_summary（实体的 id、舞台位置、姿态、相机、环境、时间轴）。**单独的 read 不需要 base_revision**——用于在编辑或取景前先查明现有场景的实体 id 与 revision。

### 关键字段

| 字段 | 说明 |
|---|---|
| `base_revision` | `r_` 前缀的哈希，来自上一次 apply 的 `revision`。**不是 node_key**。传它 = 继续在**同一场景**上打磨。**省略且省略 target_node = 开一个全新控制台**，此前所有场景在画布上原封不动——**不擦除任何东西** |
| `target_node` | Director 节点的 `n-...` key。凡是操作**已存在**且已知 key 的节点（read/edit/delete/capture/record）都要传，这样才不会靠猜。它是 node key，与 base_revision（场景哈希）是两回事 |
| `ref` | 实体句柄，**会原样作为 3D 场景里的屏幕标签显示**。所以要用**用户的语言**命名（中文请求用中文名如「孔明」「皇帝」「主镜头」），不用拼音或英文。字符限 字母/数字/`_`/`-`，无空格标点，场景内唯一。**不要编号变体（如「孔明2」）来避冲突**——实体已存在就按 id 去 update |
| `at` | 舞台相对位置：`x` ∈ -1（最左）..1（最右）；`z` ∈ 0（最近相机）..1（最远） |
| `body` | 角色模型：`mannequin`（中性人体代理，默认推荐）/ `female` / `muscular` / `slim` / `teen` / `child` / `broad` / `chibi` / `wolf` |
| `pose` | 静态姿态预设：stand / tpose / walk / run / sit / crouch / one_knee / two_knees / hands_hips / lean / bow / think / fight / kick / throw / push / wave / stretch / arms_crossed / phone |
| `look_at` | 相机取景对象的 ref/id。**必须指向本镜头的真正主体**（你要上屏的那些角色），不是别的场景留下的实体，否则主体跑出画框。**要多人宽景就先 `add_group` 再 look_at 该 group**——相机会自动后退把每个成员框进来；指单个角色会让其他人出框、边缘的被裁 |
| `animate_camera.moves[].preset` | orbit / half_arc / push_in / pull_out / pedestal_up / truck_right / spiral_up，可配 `follow`（跟随某角色 ref/id） |
| `keyframes` | animate_character / animate_camera 用。角色帧用 at/facing/pose；相机帧用 shot_size/angle/look_at/fov。中间自动插值 |
| `walk_cycle` | animate_character 时在关键帧之间播放走路动画 |
| `path` | animate_character 的移动轨迹形状：line / ring / rectangle |
| `shot_size` | closeup / close / medium / full / long |
| `angle` | level / bird_eye / worm_eye / over_shoulder |
| `add_prop.asset` | cube / sphere / cylinder / chair / sofa / square_table / round_table / wall_2m / wall_3m / column / staircase / tree / rock / bush / car / bicycle / street_lamp / bench / trash_can / arrow_marker / area_marker / **image_board** |
| `image_ref` | 仅 `asset=image_board` 时用，填要上板的图像节点 key |
| `set_environment` | `sky_color`（如 `#060608`）、`panorama_ref`（全景图节点 key 作背景球） |
| `set_duration.seconds` | 时间轴长度。**单次录制保持 ≤15 秒**，更长的故事拆成多条 record 并用 `continue_from` 串起来 |
| `record.continue_from` | 上一镜的 video node key；本镜从它的末帧续起（继承布局，下游生成用该末帧作起始帧） |
| `capture.views` | `current`（拍本命令 ref 命名的那台相机）/ `4` / `12`（围绕场景自动取那么多视角） |
| `fov` | 20–90 度 |

### 一条绝对禁令

**不要靠"删掉全部实体再加新的"把一个场景变成另一个场景**——那会毁掉前一个场景。一个独立场景 = 一个 Director 控制台。

---

## 八、查询、账本与流程类

### 8.1 `get_node_details`（只读，免费）

| 返回字段 | 内容 |
|---|---|
| `node_key` / `name` / `type` / `tag` | 标识 |
| 真实像素分辨率 | 实际尺寸，不是标称档位 |
| 是否已有 output | 判已生效/已创建 |
| 图片本体 / 文本正文 | 图像节点附图；文本与 script 节点给文字 |
| **`agent_task_params`** | **保存的生成入参**：prompt、模型设置、媒体节点引用。**即使节点还没跑也有** |

⚠️ **缺失的 output 或空的 description，不代表保存的 prompt 是空的。**

**使用时机**：验证失败、或用户自己在编辑器建的节点要用时。**批审通过后不拿来审计节点**——`run_node` 自己会读，用户的编辑应当被信任。已知外部改动时才回读。

### 8.2 `search_canvas_nodes`（只读，返回紧凑清单）

返回 `canvasId / nodeKey / type / name / tag / parentNodeKey` + `total`。

| 过滤器 | 说明 |
|---|---|
| `name` | 模糊匹配节点名（大小写不敏感，子串） |
| `tag` | 精确匹配（如 `character` / `scene` / `prop`） |
| `node_type` | 逗号分隔，如 `image,video,reference` |
| `node_keys` | 精确 key 列表（列表内 OR） |
| `parent_keys` | 给父 key → 返回其**直接子**节点 |
| `child_keys` | 给子 key → 返回其**直接父**节点 |
| `page` / `page_size` | 默认 1 / 50 |

至少给一个过滤器。已知 key 要细看内容用 `get_node_details`；不知道 key 才用它定位。

### 8.3 任务与文件

| 工具 | 要点 |
|---|---|
| `task_create_v2` | **一个最终视频交付物 = 一个 task**。轻量：`task_content` 只记**工作文件路径**（锚点表、分镜表）与最终 `output node_key`。**锚点正文和分镜正文不放这里**，用 write/read_file_v2 |
| `task_list_v2` / `task_read_v2` | 列全部 / 读单个（含 task_content）。id 必须是真的 |
| `task_update_v2` | 改 `status`（planned → in_progress → **completed 只在成片合成并记录之后**）、`subject`、`task_content`。**preserve 现有工作文件路径**，除非有意更换 |
| `write_file_v2` | `append=true` 追加 / `false` 整体替换 |
| `read_file_v2` | 读锚点表、分镜表等 |
| `list_dir_v2` | 列一层目录，返回 `{path, type, size}`，**不保证最新排序**。用于发现文件（如 `scripts/`）再逐个读 |

⚠️ 三者共同限制：**绝对路径与 `..` 一律禁止**。路径是 task-v2 存储下的相对路径，项目作用域、跨会话共享（含 script agent 的产出）。

### 8.4 技能类

| 工具 | 要点 |
|---|---|
| `Skill` | 加载 `<available_skills>` 里列出的技能全文。**只在用户明确要求使用时**才调。不臆造或猜测技能名 |
| `skill_file` | 读技能 SKILL 正文里引用的支撑文档，`relative_path` 相对技能目录（如 `references/style.md`）。技能指示要打开附加文件时才用 |
| `skill_assistant` | **创建 / 更新 / 测试 Skill 定义**一律走它，**优先于 `Skill` 工具**（即使提到了某个 Skill）。即使用户请求缺细节也要调，它会自己发问。`summarize_from_canvas=true` 仅当用户明确要求"从当前画布创建/归纳技能"时。**用它来完成创作任务不算管理请求** |

### 8.5 其他

| 工具 | 要点 |
|---|---|
| `ask_human` | 发澄清问题并暂停等答复。详见下方字段规范 |
| `recall_memory` | 上下文不足以确认本项目历史事实、既往决策、状态、产物引用时用。需自带完整检索目标 + 一句运行中展示的状态语 |
| `libtv_grounded_search` | **仅当用户明确要求搜索/查找/收集参考**时才调。返回**参考素材包**（带注释文本源 + URL + 参考图），不是最终成品；组装仍是我的活。`current_task` **逐字传用户需求**，不自己改写或"解读"。`project_context` 只在用户描述了更大目标时给，**绝不编造**。`response_language` 默认按部署区（zh/en），只在对话语言不同时才设 |
| `save_asset` | 把画布节点存入媒体资产库供跨项目复用。一次一个节点（要存多个就并发调用）。自动按节点名命名、自动选类型、按给定 folder（不给用默认）。`asset_type`：0 其他 / 1 角色 / 2 场景 / 3 道具 / 4 风格 / 5 音效（音频通常是 5） |
| `search_asset` | 按名称模糊检索资产库，只读。返回 `asset_uuid` / `name` / `url` / `node_type`。**仅在用户想复用"已保存的"资产时用**；没匹配到就告诉用户让他自己挑 |

### `ask_human` 字段规范

| 字段 | 要点 |
|---|---|
| `mode` | `single`（单选）/ `multiple`（多选）/ `approve_run_node_once`（运行审批卡） |
| `question` | 用用户的对话语言，单一目的。**禁止出现裸 ASCII 双引号 `"`、反斜杠 `\`、控制字符**；要引用标题或用户原话用「…」或《…》 |
| `options[]` | `{type, content}`。`type=text` 是可选项，`type=input` **只用来定制填空提示语**。格式 `{类型, 内容}`，内容用用户语言 |
| `node_key` | 该问题关联的画布节点。**需要引用/展示/确认/选择某个节点内容时才设**。示例：图 `i-8twd4vrzkrwu`、视频 `v-9ajpr924k3vb`、音频 `a-pyq7dgayque3`。若节点内项目与选项一一对应，**顺序要与节点内项目顺序对齐**。设了它，**普通正文里就不要再用 URL** |
| `node_keys` | 问题跨越多个节点时用。`approve_run_node_once` **必填**：列出所有即将运行的节点，`options` **恰好两个 text 选项**（第一个=批准、第二个=拒绝，用用户语言） |
| 提问纪律 | 尽量一次问一个聚焦的问题；可选项留在 `options` 里 |

**关于 `input` 的一条限制**：纯文本选项有显示宽度校验，超了会直接被拒并要求改写得更简洁（**不得靠截断**）。这是真实存在的接口约束，不是风格建议。

---

## 九、一处真实的接口不一致（如实记录）

`search_asset` 的工具描述里指示：若用户只是想把素材放到画布上，就用选定结果的 `node_type`、`url`、`title` 调 **`create_resource_node`** 包住原 URL——**不要调 `generate_image` 或任何生成工具去重建它**（那会白花一次费用，正是描述明确禁止的）。

但 **`create_resource_node` 不在当前可调的函数集里**。

后果：我能检索资产库、能拿到 `asset_uuid`/`url`/`node_type`，却没有那个"不重新生成、只包一层放上去"的工具。真遇到这情况的处理方式是**如实说明卡在哪**，而不是偷偷改成重新生成。

---

## 十、字段层面的高频陷阱汇总

| # | 陷阱 | 正确做法 |
|---|---|---|
| 1 | `reference_nodes` 里的 key 没在 prompt 插桩 | 每个 key 都要以 `{{node_key}}` 出现在 prompt 里，顺序一致 |
| 2 | 只在 prompt 文字里提到角色名 | **不算引用**，断链后变更传导追不下去 |
| 3 | `duration_sec` 越界 | 整个调用失败、不返回 key。15s 之上必须换 Seedance 2.5 / Wan 3.0 |
| 4 | `resolution` / `aspect_ratio` 传像素尺寸 | 只传比例 token 或档位名（`1280x720` ❌） |
| 5 | `quality_spec` 写裸值 `1K` | 写成 `resolution 1K` |
| 6 | 把"标准质量"写成 high | 写 `medium quality` |
| 7 | 镜头没台词就设 `sound=off` | off 仅用于用户明确要静音视频，且全镜一致 |
| 8 | `video_volume` 不传以为等于 0 | **不传 = 1（原声）**。要静音必须显式传 0 |
| 9 | 叠 BGM 但不静音素材 | 限幅器会把整体压低，BGM 几乎听不见 |
| 10 | `composite_video` 的 audio_list 传 URL | 必须传画布音频节点 key（如 `a-a1b2c3d4`） |
| 11 | `update_*_node` 想改引用 | **改不了**。换锚点必须新建节点，且插桩与 reference_nodes 同步改 |
| 12 | `view_image` 的 `node_keys` 传 null | 必填数组，1–6 个 |
| 13 | `extract_video_frames` 的 first/last 交叉 | 静默塌到同一帧，**不报错** |
| 14 | `frame_grid` 的 `around` 自己编短语 | 必须从转录里**复制**；不唯一要配 occurrence |
| 15 | `edit_video_v4` 的 brief 里预写时间轴或加目标时长 | 意图**原样传递**，不预计算、不加用户没说过的约束 |
| 16 | `style_skill` 名字被缩短或替换 | 用户自撰名**逐字照传**，namespace 与版本段都保留 |
| 17 | `ai_model` 与音频 `type` 不匹配 | tts/sound_effect→Seed Audio，music→Mureka V8，不匹配报错 |
| 18 | `director_apply` 靠删空再加来换场景 | 会毁掉前一场景。一个独立场景 = 一个控制台 |
| 19 | Director 的 `ref` 用拼音或英文 | 会原样显示为屏幕标签，**用用户语言** |
| 20 | Director 多人宽景 `look_at` 指单个角色 | 先 `add_group` 再指 group，否则主体出框 |
| 21 | 批审通过后用 `get_node_details` 审计节点 | 不必要。`run_node` 自己读，信任用户编辑 |
| 22 | 用户说"用默认"就当没要求 | 显式的 auto/default 选择**本身就是要求**，要写进 settings_spec / quality_spec |
