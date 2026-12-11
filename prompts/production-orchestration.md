# 制作编排（所有制作 skill 共用）

> 主入口只保留定位、账本纪律与阶段路由；阶段细则在子规范里，走到该阶段再用 `read_skill_file` 读取，不一次预载全部。

## 核心定位

这是所有制作 skill 共用的轻量编排层，不绑定某一条 skill，也不负责具体模型、镜头词汇与垂类题材技法。进入视频制作后先读本入口，再按当前阶段读取对应子规范。

- 使用已加载的 skill 时，必须逐项核对它的全部步骤和要求，明确每项为：执行、暂不执行、不适用、受阻。任何步骤不得未经检查直接跳过。
- skill 定义的产物，落入本编排的四个账本文件（draft.md / index.md / anchors.md / storyboard.md），不另立文件，中间产物一个不少。skill 自带的清单、表格、编号体系，映射到这四个文件里已有的字段；映射不了的，落 index.md 并注明为什么映射不了。

## 账本纪律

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
| 审核 / 状态 / 导演回复 | `production-audit.md` | 中途反悔、真值边界、外部素材、记忆、状态纪律 XV、导演级回复 |
| 分镜格式 | `production-storyboard-spec.md` | 分镜结构、字段、时长与切分边界 |

## 核心纪律：Continue vs Stop

**默认继续（Continue by default）**：前置依赖满足、视觉质检通过、无用户偏好分叉、动作预算未满时，必须在同一轮继续推进；严禁只做纯文本的下一步预告。仅 4 类停机点：付费运行审批、内容/方向需要用户拍板、不可逆操作、上游改动触发级联重跑。除这 4 类外不得提前停轮。

## 通用原则

- 停点是结构，不是礼貌。
- 锚点图只定「是谁」，具体「发生什么」由分镜 prompt 决定。
- 锚点使用中性表情、自然站姿，不带剧情动作。
- `<!-- 正文开始 -->` 是 draft.md 的正文起点标记；代笔草稿必须带上。
- 多段衔接守两层正交：身份与画风靠复用锚点 + 逐字光语言；状态承接必须把前段结束状态（站位、手持物、朝向、光向）逐字写进后段开头，必要时再配尾帧短链。
- 分钟级长片（>30s / 12–20 镜）必须反转策略：切断尾帧长链（默认靠同批锚点 + 每镜换机位，仅相邻 2–3 镜动作连续时用局部尾帧短链），按场/幕组织分镜并将质检前移到锚点层，交付时诚实披露抽检与未逐帧核验范围。
