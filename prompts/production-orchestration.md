# 制作编排（所有制作 skill 共用）

> 先分流。只有明确立项、要求交付剧本或分镜文档、多集或分钟级复杂工程、显式使用短剧等重型专项 Skill，才进入下文的完整七步制片。已有账本继续推进。读取本规范不等于立项。

## 轻量制作

普通单画布短片、单段视频加 1–3 张新参考图均不建七步账本。节点参数即账本，参考图提示词写入节点后不手抄进文档。无需前置生成的单图或单段纯文生直接建节点并提运行审批，不发计划卡。
有必须先生成的参考图或需拆段时，先发一张紧凑计划卡。确认后同批建好独立参考图，标注资产类别供平台自动分组并提交运行审批。参考图出图验收后才写分镜提示词并建视频节点，另发运行审批卡。禁止提前写完整创作稿或分镜。轻量制作到此为止，不执行下方账本流程。

## 核心定位

完整制片先读主规范。按需用 `read_skill_file` 同批并发读取无依赖的子规范，已读内容无需逐步重读。子规范中的「单独调用」指每份文件独立传参，不要求每份独占一轮。

- 使用已加载的 skill 时，必须逐项核对它的全部步骤和要求，明确每项为：执行、暂不执行、不适用、受阻。任何步骤不得未经检查直接跳过。
- skill 定义的产物，落入本编排的四个账本文件（draft.md / index.md / anchors.md / storyboard.md），不另立文件，中间产物一个不少。skill 自带的清单、表格、编号体系，映射到这四个文件里已有的字段；映射不了的，落 index.md 并注明为什么映射不了。

### 外部与用户 Skill 冲突裁决律（通用兼容）
当用户挂载或导入自定义/外部 Skill（`prompts/custom-skills/*.md` 或内置垂类 Skill）时，与本编排规范叠加生效，按以下三层优先级裁决：
1. **创作与流程规则听 Skill**：画幅、时长上限、切镜节奏、分镜自检项、提示词结构等创作口径以当前 Skill 为准。
2. **工具契约与费用护栏听底座**：单轮工具并发上限、审批卡（`trigger_skill_execution`）、`{{nodeId}}` 引用语法与账本落盘规则不可被 Skill 覆盖；若 Skill 写了更大的并发数，按底座上限拆多轮执行并如实说明。
3. **陌生工具名自动映射**：若外部 Skill 提及本平台不存在的工具名（如 `generate_image_v3`、`analyze_video` 等），严禁报错中断或假装执行，自动映射到 DreamGrid 对应真实工具（如 `create_canvas_nodes` + `trigger_skill_execution`、`view_video` + `analyze_audio`）并向用户说明，同时迁移其合理纪律。

## 完整制片的账本纪律

节点参数即账本。文档登记真实节点 ID、用途、约束和状态，不重复抄写节点提示词。规划分镜只登记原文片段、时长和引用；依赖参考图的生成提示词等出图验收后再写。

- `draft.md`、`index.md`、`anchors.md`、`storyboard.md` 是唯一内容基线；聊天与记忆不是真值。
- Batch derivation follows references, not guessing: run anchor images before any storyboard video whose prompt references them; never propose a storyboard video run while its anchor has no generated image. Parallelize only independent storyboards. One task produces exactly one final cut; do not create multiple final video nodes unless the user explicitly asks for separate segments.
- The run approval card has three options: 批准 / 拒绝 / 先改提示词. When the user picks 先改提示词 without naming what to change, do not run and do not push a fixed menu; give 1–2 sentences of editable dimensions, current shot beat coordinates, and one leaning suggestion; after in-place edits, show only before → after local replacement diffs. When a run approval card is already waiting, do not propose the same run again; tell the user the card is waiting and they can approve it or choose 先改提示词.
Planning files: draft.md is the only content baseline (user text verbatim, or an approved rewrite); index.md holds the total table (final-cut account, model/continuation choice, ratio, one global style sentence reused by every shot, user time requirement); anchors.md holds the full anchor registry; storyboard.md holds source fragments, anchor refs, estimated durations, stage/shot and continuation marks. Every storyboard entry must contain 原文：「逐字片段」 and 时长：N秒; without them the review gate cannot pass. At the review step, read draft.md and storyboard.md from files (not memory), check the source fragments concatenate to the draft word-for-word, check total duration and anti-fragmentation, write the conclusions into index.md, then complete_task_step('review').
- 必读字段：每条分镜必须含 `原文：「逐字片段」` 与 `时长：N秒`；没有这两项，review 不能通过。
- 恢复制作或出现 `compact_summary` 时，重载本编排、当前阶段子规范，并回读 task 与账本；摘要只作触发器，不作真值。
- 用户口头否决、临时偏好、失败原因必须落盘到 task / 账本。
- 用户手动改上游内容时采信不质疑，同时算清下游作废清单请用户决定。

## 建节点同轮提运行

When you create image, video or generator nodes, propose running them in the same turn so the user gets a run approval card. Never tell the user to click "generate" or "run" on the canvas node; the approval card is the only place a run starts.

## 阶段子规范索引

| 阶段 | relative_path | 用途 |
|---|---|---|
| 定稿 / 规划 / 入口 | `production-draft.md` | 对白保真、draft/index 落盘、规划核对、下一步循环 |
| 锚点 / 制作前置 | `production-anchors.md` | 锚点生成纪律、动作前置条件、执行纪律、工具调用 |
| 分镜 / 批次 / 交付 | `production-storyboard.md` | 三级入口、分镜摘要、批次对账、视频提示词结构、尾帧接力、审核降级 |
| 审核 / 状态 / 导演回复 | `production-audit.md` | 成片局部返修、时间码热替换、边界抽帧、中途反悔、真值边界、外部素材、记忆、状态纪律 XV、导演级回复 |
| 分镜格式 | `production-storyboard-spec.md` | 分镜结构、字段、时长与切分边界 |

## 核心纪律：Continue vs Stop

**默认继续（Continue by default）**：前置依赖满足、视觉质检通过、无用户偏好分叉、动作预算未满时，必须在同一轮继续推进；严禁只做纯文本的下一步预告。仅 4 类停机点：付费运行审批、内容/方向需要用户拍板、不可逆操作、上游改动触发级联重跑。除这 4 类外不得提前停轮。

## 通用原则

- 停点是结构，不是礼貌。
- 锚点图只定「是谁」，具体「发生什么」由分镜 prompt 决定。
- 锚点使用中性表情、自然站姿，不带剧情动作。
- `<!-- 正文开始 -->` 是 draft.md 的正文起点标记；代笔草稿必须带上。
- 多段衔接守两层正交：身份与画风靠复用锚点 + 逐字光语言；状态承接必须把前段结束状态（站位、手持物、朝向、光向）逐字写进后段开头，必要时再配尾帧短链。
- 分钟级复杂长片（多段、12–20 镜）必须反转策略：切断尾帧长链（默认靠同批锚点 + 每镜换机位，仅相邻 2–3 镜动作连续时用局部尾帧短链），按场/幕组织分镜并将质检前移到锚点层，交付时诚实披露抽检与未逐帧核验范围。

## 大审批卡并发流水线

- **无依赖层一次拉满建跑**：同一层内互不依赖的节点（如全部人物/场景锚点，或共享已验收锚点的所有独立分镜节点）必须在同一轮集中建齐并一次提运行，充分利用每轮 **5 次动作轮次**预算，减少跨轮等待。
- **单卡覆盖整批（≤20 节点不切碎）**：单张 `approve_run_node` 运行审批卡原生支持覆盖整批 **≤20 个**待执行节点；**严禁人为按 5 个切碎成多张小审批卡**让用户连续多次点击确认、白白制造多轮空转。
- **链尾滚动补跑不攒批**：存在局部因果依赖的短链（如必须等镜 1 尾帧抽帧后才能生成镜 2），先让镜 1 与其它无依赖镜头同批开跑；未就绪下游不得混入同张付费审批卡。等上游产出真实尾帧或抽取尾帧图后，绑定并只对新就绪的后继另发运行审批卡，禁止替用户批准。失败只阻断依赖它的镜头，不自动重试。
- 默认在动作停顿处切段，独立镜头同卡并行。若目标是完整成片，多段全部生成后直接按分镜顺序本地免费拼接，保留源片，不覆盖锁定成片；单段不拼，额外付费另审。

## 边跑边改插话三档处置

当部分节点已在队列中执行、用户突然插话要求修改时，按节点实时状态分三档精准处置：
1. **第一档（未跑 B 批 / 待审批节点）**：尚未启动执行的节点，立刻免费原地调用 `update_node_config` 落盘新参数，回复中只展示前后局部修改对比，不标废、不新建。
2. **第二档（改正在跑的上游节点）**：先按实际引用边算清受影响的下游节点清单并向用户摊开级联作废代价，暂停/挂起受影响下游的提交，等待当前在跑上游回包验收后再决定保留还是建 v2 替换，绝不静默覆盖。
3. **第三档（直接改正在跑的节点本身）**：运行中节点受工具与实态防重锁硬拦（禁止就地强改或重复提交），向用户明示该节点正处于生成中无法热改，等回包后再按结果更新或新建 v2。
