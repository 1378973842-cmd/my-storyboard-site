# LibTV 高阶机制手册 III：跨镜承接落地 · 后期合成双通道

> 承接《能力矩阵与上下文行为契约》《拉片复刻 · 预设×导演台 · 技能管理》。
> 本文只覆盖**工具面可查证的参数与行为**。编排 spec 的阶段编号（如 G5/G6）与 spec 正文属运行时内部，不复述；下文一律按"后期阶段"表述，判据取自工具契约本身。
> **两条前置纠偏**：
> 1. 工具箱里**没有** `edit_video`（不带 `_v4`）。`edit_video_v4` 是"派一个编辑代理渲染成片"，**不是**时间区间裁剪器。
> 2. 精确裁剪视频区间的唯一原语是 **`composite_video`** 的 `start_position` / `end_position`（负数从尾部数）。音频侧对应的是 `edit_audio(operation='clip')`。

---

# Part 1 · 尾帧承接与尾段续写：真实工具映射

## 1.1 四个动作 → 四个真实调用

| 意图 | 真实调用 | 为什么不是别的 |
|---|---|---|
| **抽前镜最后一帧成图节点** | `extract_video_frames(source_video_node_key=<前镜>, frames="last", last_frame_index=0)` | `last_frame_index` 是**从尾部倒数**的帧偏移，`0` 就是最后一帧。`frames="last"` 只出这一张，不浪费一次首帧生成 |
| **抽前镜任意第 t 秒的帧** | `extract_video_frames(..., frames="first", first_frame_index=round(t × fps))` | 正向偏移无上限，任意秒可达。返回值里附带**该帧实际所在秒**，用它校准而不是用自己算的 |
| **切前镜最后 5 秒成视频节点** | `composite_video(video_list=[{"node_key": <前镜>, "start_position": -5}])` | ⚠️ 不是 `edit_video_v4`（那是渲染成片，会派代理、会自己拿主意），也不是 `edit_audio`（只管音频）。`start_position=-5` 语义是"从结尾倒推 5 秒开始"，`end_position` 省略即跑到片尾 |
| **切前镜中间某段（如 3–9s）** | `composite_video(video_list=[{"node_key": <前镜>, "start_position": 3, "end_position": 9}])` | 两个都是**源片上的**秒数，相对同一个 clip 计 |

### composite_video 用作"裁剪器"时的三条注意

| 注意 | 说明 |
|---|---|
| 它会**新建一个 VIDEO 节点**并返回其 node_key | 不是就地修改前镜；前镜原样保留，账本上"尾段"是独立一行 |
| 默认**不设** `resolution` / `aspect_ratio` | 两者都省略时输出**跟随源视频**。传了就会重缩放——除非你明确要改画幅，否则别传 |
| 单元素 `video_list` 是合法用法 | 它就是"一条源的子区间"，不是"必须多片拼接" |
| 源声默认保留（`video_volume` 缺省 1） | 只要画面尾巴时通常无所谓，但若尾段还要往下混音，记得显式处理 |

## 1.2 尾帧图喂下一镜：放哪儿？

**结论：放 `start_frame_image_node`，不是只塞 `reference_nodes`。两者不等价，也不必重复放。**

| 字段 | 语义强度 | 后果 |
|---|---|---|
| `start_frame_image_node` | **硬约束**：这张图就是下一镜的第一帧 | 画面从该帧**起跳**；且**画幅跟随图像**，此时传 `aspect_ratio` 无意义 |
| `end_frame_image_node` | 硬约束：这张图是最后一帧 | 与首帧配对可"夹"出一段过渡（常用 `frame_prediction_plus_3s` 补尾帧） |
| `reference_nodes` | **软参考**：角色/场景/道具/风格要像它 | 不保证构图与起幅，模型自由发挥空间大 |

**三条插桩铁律**（工具契约明文）：`reference_nodes`、`start_frame_image_node`、`end_frame_image_node` **三者里的每一个 key 都必须在 prompt 中以 `{{node_key}}` 出现**，且按 prompt 内出现顺序排列。只在文字里提到"接着上一镜"不算引用，链就断了。

### 下一镜的标准装配

| 槽位 | 装什么 |
|---|---|
| `start_frame_image_node` | 1.1 抽出的**尾帧图节点** |
| `reference_nodes` | 角色锚点、场景锚点、道具锚点（**不重复放尾帧**——它已在首帧槽） |
| `prompt` | `{{尾帧key}}` 作为起幅 + `{{角色锚点}}` 作为身份依据 + 本镜动作/台词/光线，逐字台词用 `{}` 包裹 |
| `aspect_ratio` | **省略**（画幅跟首帧图走） |
| `duration_sec` | 按"台词按语言自然语速读完 + 无台词节拍"求和，**不由画面估** |
| `sound` | 默认 on；只有你明确要静音视频才 off（off 永久丢轨，不因"没台词/要后配/是中间素材"而关） |

> 若这一镜**既要延续前镜画面、又要换构图**（例如前镜结尾是特写、下一镜要全景接住），就别用首帧承接——首帧会把构图钉死在特写上。改走：只引锚点 ＋ 导演台 `capture` 定新构图作首帧。

## 1.3 承接方式的四级决策表

| 你要的连续性 | 选 | 关键参数 | 代价 |
|---|---|---|---|
| **动作不间断**（一个长镜头被切开、或前镜末尾动作要在下一镜里继续做完） | `video_action_type='extend'` | `reference_nodes` 含**至少一个视频**（被加长的那个）＋可选角色/风格图，全部插桩 | 结果**保留源帧率与尺寸 ⇒ `aspect_ratio` 被忽略**；并非所有模型能 extend，点名一个能做的或不设 ai_model 让后端挑 |
| **画面起点严格等于前镜终点** | 抽尾帧 → `start_frame_image_node` | 见 1.2 | 构图被首帧钉住，运镜自由度下降 |
| **只借前镜的空间关系与人物位置**，构图要变 | 尾段（`start_position=-5`）作参考 ＋ 锚点图 | 尾段节点进 `reference_nodes` | 需要 prompt 里写清"参考 {{尾段}} 的空间关系，但改为 XX 景别" |
| **完全新镜头**，只共享角色/场景身份 | 只引锚点图 | 不进任何前镜视频 | 最省，但空间连续性靠锚点与导演台兜 |
| **多镜空间关系必须一致**（对峙、并肩、绕桌） | 导演台 `record` ＋ `continue_from=<前镜视频节点键>` | 继承布局、**用前镜尾帧作本镜首帧** | 单次时间轴 ≤15s，更长拆多次串接 |

## 1.4 实操：fps 从哪来（算 first_frame_index 的前提）

| 方法 | 做法 |
|---|---|
| 首选 | 先跑一次 `view_video`（不传窗口，整片一页概览）。它**逐帧返回真实 frame time 与 frame number**，用相邻帧的 Δt / Δn 反推 fps（常见 24 / 25 / 30） |
| 校验 | `extract_video_frames` 返回值里带**该帧实际所在秒**。若与你想要的 t 偏差超过一个节拍，按返回的秒重算偏移量再抽一次 |
| 不要用 | 拿 `get_node_details` 的分辨率猜 fps——它给的是**真实像素尺寸**，不含帧率 |

> 顺序红利：`view_video` 的帧上**词级标签只在视频已转写后才出现**。所以先 `analyze_audio` 再 `view_video`，一次拿到"这一刻的画面 + 这一刻在说什么"，切点与台词的对齐不用二次拼。

## 1.5 承接链路上的三个静默失败

| 坑 | 现象 | 规避 |
|---|---|---|
| **反向索引塌缩** | `last_frame_index` 解析到的时间戳若**早于** `first_frame_index`，两者塌成同一张图，**不报错** | 抽尾帧只用 `frames="last", last_frame_index=0`，不要同时给正向索引 |
| **引用未插桩** | 节点建了、跑了，但下游没拿到尾帧/锚点，画面各说各话 | 三个引用字段的每个 key 都要在 prompt 里有 `{{}}`；账本行的"引用锚点/续镜锚点"列全部进引用字段 |
| **被引用节点变了** | 前镜 update 参数、在原键上重生成、或被新节点替换 ⇒ 前镜回到"已创建"，**下一镜现有结果作废** | 沿引用链找出全部派生物（派生锚点、镜头视频、合成），已生效的用一次列清单请你选"原节点重生成"或"新建并标废弃旧节点"；我不自行决定，变化来源与你的决定记入账本 |

---

# Part 2 · 后期双通道：composite_video vs edit_video_v4

## 2.1 能力矩阵（一眼看完，别猜）

| 能力 | `composite_video` | `edit_video_v4` |
|---|---|---|
| 多片按序拼接 | ✅ `video_list` 列表序 | ✅ |
| 精确裁区间 | ✅ `start_position`/`end_position`（支持负数） | ⚠️ 由代理判断，brief 里**不许**我写死时间戳 |
| 叠音轨（BGM/旁白/音效） | ✅ `audio_list`，每条有精确 `start_time`/`end_time` | ✅ 但音轨**必须已存在为节点** |
| 逐轨音量 | ✅ `video_volume` / `audio_volume`（线性 0–1） | ✅ per-track volume + fades |
| **语音下音乐自动闪避（ducking）** | ❌ **没有** | ✅ ducking under speech |
| **转场**（fade/dissolve/wipe/到黑白） | ❌ **没有** | ✅ |
| **字幕**（静态/动画/逐词高亮） | ❌ | ✅ |
| 画中画 / 分屏 / 全屏插图（圆形或圆角遮罩） | ❌ | ✅ |
| 图形叠加（章节卡/关键词条/标题/数字计数） | ❌ | ✅ |
| 纯排版片（无素材，文本图形由 HTML 渲染） | ❌ | ✅（`source_node_keys` 可为空） |
| 调色 | ❌ | ✅ |
| 输出尺寸/画幅 | ✅ `resolution`（短边）+ `aspect_ratio`，**省略则跟随源** | ✅ |
| 出**纯音频** | ✅ `output_format='mp3'/'wav'` 且 `video_list` 留空 | ❌ |
| 复用既有剪辑节点 | ✅ `reuse_clip_node_key` | ✅ `clip_node_key` |
| 生成新素材（画面/图/配音/音乐/音效） | ❌ | ❌ **明确不能** |
| 改画面内容（换脸换人/换背景/风格迁移/擦水印硬字幕） | ❌ | ❌ **明确不能**（只能盖住或裁掉）；要改画面走 `repaint` |

## 2.2 分工判据（三条就够）

| 判据 | 走 |
|---|---|
| 只需要"按顺序接起来 ＋ 铺一条乐/一条旁白 ＋ 处理源声" | **`composite_video`** |
| 出现任何**画面层**诉求：字幕、转场、画中画、分屏、图形卡、调色、纯排版 | **`edit_video_v4`** |
| 需要 **ducking**（人声起来音乐自动让路） | **`edit_video_v4`**（composite 只有线性求和＋整体限幅，做不到闪避） |
| 需要**逐秒精确**的音轨落位、且不希望代理自己拿主意 | **`composite_video`** |
| 出**纯音频**交付 | **`composite_video`**（`output_format` 选音频格式、`video_list` 空） |

## 2.3 哲学相反：命令式 vs 声明式

| | `composite_video` | `edit_video_v4` |
|---|---|---|
| 谁算时间 | **我算**。`start_time`/`end_time`/`start_position`/`end_position` 全部由我给出精确秒值 | **代理算**。`brief` 传自然语言意图，工具描述明文要求：**不要预计算时间戳、布局、位置** |
| brief 里能加什么 | n/a | **只能是你（用户）说过的**。尤其**不许我自作主张塞一个目标时长** |
| 返回什么 | 一个新 VIDEO 节点 key | 成片节点、`clip_node_key`（供后续精修同一支片）、以及**代理自己做了哪些 adjustments** |
| 耗时 | 一次渲染 | 简单剪辑数十秒；带字幕/叠加图形要几分钟（它会自己 probe、转写、检查素材） |
| 风险 | 时间算错就错到底，但**完全可复现** | 代理可能"替你优化"出你没要的东西 → 必须读它回报的 adjustments 并核对 |
| 画布卫生 | 不传 `reuse_clip_node_key` 会攒出「智能剪辑 2/3/4…」 | 传 `clip_node_key` 才是在**同一支片**上迭代（画布保留一个智能剪辑节点＋一个成片节点，就地更新） |

> **最常见的误用**：把 BGM 落位写成 `edit_video_v4` 的 brief 里一句"第 12 秒进音乐"。要么改用 `composite_video` 的 `audio_list.start_time=12`，要么在 brief 里用自然语言描述意图（"旁白结束后起乐"）交给代理定秒。

## 2.4 composite_video 的音量冲突：机制与解法

### 机制（决定一切的那句话）

> 所有视频的**自身声音** ＋ `audio_list` 里**每一条轨**，**线性求和**；随后 peak limiter 把**整条混音一起压下来**防削波。

三个直接推论：

| 推论 | 后果 |
|---|---|
| 留源声 ⇒ 后配的乐/旁白**几乎听不见** | 因为限幅是压整体，不是压源声。想让旁白清楚，**唯一办法是显式降/灭源声** |
| 多条 audio_list 之间**不自动平衡** | 三条轨都给默认 1 就是三条 1 相加，必然削波 → 靠各自 `audio_volume` 手动排位次 |
| `video_volume=0` 是**唯一**能去掉源视频声音的手段 | 工具描述明写：给素材加了乐又不想要素材原声？传 0 |

### 四种素材类型的推荐电平

| 素材类型 | `video_volume` | `audio_volume`（后加轨） | 说明 |
|---|---|---|---|
| **口播/讲解**（源声是废话、旁白是主体） | `0` | 旁白 1.0；BGM 0.25–0.35 | 源声全灭，旁白独占 |
| **实拍同期声 ＋ BGM** | 1.0（或 0.8） | BGM 0.2–0.3 | 要保留现场感，乐只做垫 |
| **实拍同期声 ＋ 旁白 ＋ BGM** | 0.15–0.25 | 旁白 1.0；BGM 0.2–0.28 | 同期声留一点空气，不能顶旁白 |
| **纯画面蒙太奇 ＋ 音乐** | `0` | BGM 1.0 | 全交给音乐，最干净 |

> 需要"人声起来音乐自动让路"？**composite_video 做不到**，换 `edit_video_v4` 用 ducking。或者手工近似：把 BGM 切成多段、在人声段给更低 `audio_volume`，用多条 audio_list 的 `start_time`/`end_time` 拼出音量包络——可行但繁琐，且每段都是独立轨条目。

## 2.5 标准流水线：多段分镜 ＋ 配音 ＋ BGM ＋ 字幕 ＋ 转场

**有字幕和转场 ⇒ 终点必须是 `edit_video_v4`。** 但不要让代理去管"哪段素材在第几秒"——先由我把它确定成一条 base。

### 两段式（推荐）

| 步 | 调用 | 精确参数要点 |
|---|---|---|
| **1 收齐素材** | 确认所有分镜视频、TTS 旁白、BGM、音效节点**都已生效** | `edit_video_v4` 要求源节点**渲染完成**，仍在生成的会被拒；`composite_video` 的 `audio_list` 只能用**已存在的音频节点 key**，绝不传 URL |
| **2 BGM 整形（可选）** | `edit_audio` | 整轨太长要头尾 → `operation='clip'` 取一段（**单段不受 15s 限制**）；要头尾渐入渐出 → `operation='transition'`（`transition_duration` 默认 2s）；要改响度 → `operation='volume'`（分贝，-60 全静音 / +20 约 5 倍）。⚠️ 别用 `segment` 除非真要切 ≤15s 片段 |
| **3 拼 base ＋ 铺乐** | `composite_video` | `video_list`=全部分镜（列表序即时间序，需要裁就带 `start_position`/`end_position`）；`audio_list`=[BGM `start_time=0`] ＋ [旁白 各按算好的 `start_time`]；`video_volume` 按 2.4 表选；**不传** `resolution`/`aspect_ratio` 除非明确要改（传了会重缩放） |
| **4 拿 base 节点 key** | 返回的 VIDEO node_key | 这一步的产物是**唯一时间轴真值**，字幕对齐以它为准 |
| **5 加画面层** | `edit_video_v4` | `source_node_keys`=[步骤 3 的 base] ＋ 需要插图时附上图像节点；`brief`=**自然语言**：加字幕（说明静态/动画/逐词高亮）、镜头间转场（说明类型）、需要则调色/章节卡；**不写时间戳、不写目标时长**；有技能参与（含你在界面选的）→ `style_skill` 传**完整标识** `<namespace>/<key>` 或带 `<version_id>` 钉版，**逐字照抄不缩短不替换** |
| **6 读 adjustments** | 返回的 `clip_node_key` ＋ 代理自述的调整 | 把 `clip_node_key` 记入账本的合成行；核对代理是否自作主张（尤其它的 adjustments 与你的需求冲突时，要说明并请你定） |
| **7 同帧验收** | 见《手册 II》1.5 | 两边 `extract_video_frames` 抽**同一秒**（只用正向索引）→ `view_image` 并排；小字用 `detail='high'`、局部用 `crop=[x0,y0,x1,y1]`（0–1 分数） |
| **8 迭代** | `edit_video_v4(clip_node_key=<步骤6>)` | **传回同一个 key** 才是精修这支片；省略它＝另起一支，画布会攒出 智能剪辑 2/3/4 |

### 一步到位式（何时可用）

| 条件 | 说明 |
|---|---|
| 素材已在画布、**无逐秒精确要求**、且画面层简单 | 可以一次 `edit_video_v4` 把全部分镜＋旁白＋BGM 的 node_keys 都丢进去，brief 用自然语言说清"按此顺序接、旁白压乐、加字幕" |
| 代价 | 时间轴由代理定 → **不可复现**；素材多了它自己的排序/裁切判断可能与你的分镜账本不一致 |
| 我的默认 | 分镜数 ≥3 或有精确音轨落位需求 ⇒ **走两段式**；单支短片、纯排版片 ⇒ 一步式即可 |

### 纯音频交付分支

| 需求 | 调用 |
|---|---|
| 只要一条混好的音轨（旁白＋乐） | `composite_video(video_list=[], output_format='mp3' 或 'wav', audio_list=[...], audio_volume=...)` |
| 只要裁剪/淡变/改响度 | `edit_audio` 即可，不必进合成 |

## 2.6 合成阶段的四条硬规则

| 规则 | 原因 |
|---|---|
| **引用三字段绝不传 URL** | `node_key` 必须是画布上真实存在的节点键；素材没上画布就先为它建节点再引用 |
| **合成节点要进账本** | 合成是链路末端，它的引用＝参与的分镜节点。分镜变了，合成结果作废（见 1.5） |
| **不为整个方案预先索权** | 运行审批按批发起，一次授权覆盖本批每个节点各一次运行；合成节点属于它自己那一批 |
| **BGM 是中央加的，不是每镜各加** | 单镜头的 BGM 开关默认关；音乐在后期统一铺，否则每镜各起一段乐会互相打架 |

---

# Part 3 · 速查卡

## 3.1 承接

| 诉求 | 一句话 |
|---|---|
| 抽前镜最后一帧 | `extract_video_frames(frames="last", last_frame_index=0)` |
| 抽前镜第 t 秒 | `frames="first", first_frame_index=round(t×fps)`，fps 从 `view_video` 的帧标签反推 |
| 切前镜最后 5 秒 | `composite_video(video_list=[{node_key, start_position:-5}])` ← **不是 edit_video_v4** |
| 尾帧怎么喂下一镜 | 进 **`start_frame_image_node`**（硬约束、画幅跟图、此时别传 aspect_ratio），**不是**只塞 reference_nodes |
| 动作要接得上 | `video_action_type='extend'`，reference_nodes 含前镜视频，**aspect_ratio 被忽略** |
| 多镜空间必须一致 | 导演台 `record` ＋ `continue_from=<前镜键>`（≤15s/次） |
| 构图要变但人物相同 | 不用首帧承接，只引锚点（首帧会把构图钉死） |

## 3.2 后期

| 诉求 | 走哪条 |
|---|---|
| 拼接 ＋ 铺一条乐 ＋ 灭源声 | `composite_video`（`video_volume=0`） |
| 逐秒精确的音轨落位 | `composite_video`（`audio_list.start_time`） |
| 出纯音频 | `composite_video(output_format='mp3', video_list=[])` |
| 字幕 / 转场 / 画中画 / 分屏 / 图形卡 / 调色 / 纯排版 | `edit_video_v4` |
| 人声起音乐自动让路（ducking） | `edit_video_v4`（composite 做不到） |
| 换人 / 换背景 / 去水印 | **都不是**——那是 `repaint`（edit_video_v4 明确不能改画面内容） |
| 改播放顺序 / 叠加关系 | `edit_video_v4` 或 `composite_video`，**不是 repaint** |
| 精修同一支片 | `edit_video_v4(clip_node_key=…)` ／ `composite_video(reuse_clip_node_key=…)` |

## 3.3 三个数字要记住

| 数字 | 含义 |
|---|---|
| **限幅压整体** | composite 的 peak limiter 拉的是**整条混音**，不是单轨 → 留源声就等于埋没后配音 |
| **≤15s** | 导演台单次时间轴；也是 `edit_audio(segment)` 的片段上限（`clip` 单段不受此限） |
| **3 次** | 同一产物最多重建次数；第 4 次不再试，转为向你说明原因与可选处理 |
