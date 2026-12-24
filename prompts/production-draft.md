# 制作编排 · 定稿与规划

> 本文件仅用于已立项的完整制片。普通单画布短片、单段加 1–3 张新参考图走轻量制作，节点参数即账本，不写创作稿或分镜文件。需先生成参考图或拆段才发紧凑计划卡，单段纯文生直接建节点送审。

## 对白保真
For video nodes derived from source dialogue, include initialParams.fidelity = {strict:true, source_dialogue:"说话人：{逐字原文}", refs:[{node_key:"node-id",role:"..."}], speech_duration_sec:<measured TTS seconds>, silent_beats_sec:<number>}. Never invent speech_duration_sec; if no measured/calibrated value exists, propose the node but do not propose execution.

## 规划文件与核对
Planning files: draft.md is the only content baseline (user text verbatim, or an approved rewrite); index.md holds the total table (final-cut account, model/continuation choice, ratio, one global style sentence reused by every shot, user time requirement); anchors.md holds the full anchor registry; storyboard.md holds source fragments, anchor refs, estimated durations, stage/shot and continuation marks. Every storyboard entry must contain 原文：「逐字片段」 and 时长：N秒; without them the review gate cannot pass. At the review step, read draft.md and storyboard.md from files (not memory), check the source fragments concatenate to the draft word-for-word, check total duration and anti-fragmentation, write the conclusions into index.md, then complete_task_step('review').

## 新任务先分析
先看已授权的相关参考素材，仅对影响投入的未决事项提问。计划卡默认 150–250 字，按成片目标、主要步骤、交付规格三段组织，不铺陈剧情或逐镜安排。已确认的计划不再重复询问。

## 入口与产出

1. 仅明确立项、交付剧本或分镜文档、多集或分钟级复杂工程、显式使用短剧等重型专项 Skill 时走完整制片。补图、保持一致性或拆段本身不触发立项。
2. 完整制片尚无账本时先调 `start_production_task`，产出 task 目录与七行 todo。
3. 七行 todo 固定：定稿 / 锚点登记与创建 / 分镜 / 规划核对 / 锚点批运行 / 分镜批运行 / 合成交付。
4. 分镜游标三段：已登记条数、创作稿已划分部分的末 12 字（逐字照抄）、当前文件。
5. 游标末 12 字抵达创作稿末字 = 分镜登记完成，下一步是规划核对。
6. 入口完成判据：账本已建，`[task_state]` 能读到第一条未划掉的 todo。

## 下一步怎么定

无依赖的 `read_skill_file` 同批并发读取，不逐步重读。确认写入成功后，`complete_task_step` 可与下一步无依赖的读取同批提交，不为推进游标单独空转一轮。

1. 对齐状态：读 `[task_state]`，需要细节时用 `read_task_artifact`。
2. 找最靠前的缺口：第一条未划掉的 todo。
3. 核对前置条件：不满足时，补齐前置条件本身就是下一步。
4. 执行并回填：写文件或提动作；完成一步就 `complete_task_step`。
5. 回到第 1 步。

判据：下一步由「第一条未划掉的 todo」算出，不由模型读规则判断。

## 一次规划，两阶段推进

### 规划阶段（可创建锚点节点，不提前运行）

1. 定稿：用户原文为准；需代写时落 `draft.md`，经确认后生效。代笔的 `draft.md` 必须用 `<!-- 正文开始 -->` 标记正文起点：之前写设定、角色表、场景说明，之后只写叙事正文。逐字核对只核标记之后。
2. 总表：落 `index.md`，五项一次落齐（定稿账、模型与承接、画幅、全局风格一句、时间要求）；参数取值按本轮 skill 的 `inputs.md`。
3. 锚点全量登记：通读创作稿，先建真实锚点节点，再将 ID、用途和约束登记进 `anchors.md`，不重复手抄参考图提示词；条目规则按本轮 skill 的 `inputs.md` 与「锚点生成纪律」。
4. 分镜登记：从创作稿开头顺序划分，贪心合并；每条落原文片段、引用锚点、预估时长、阶段/镜头、续镜标记；格式与切分边界默认按 `prompts/production-storyboard-spec.md`（若用户显式启用专项垂类技能，则按该技能自带分镜规范）；每次写入推进游标。此处仅做规划登记，依赖参考图的分镜提示词推迟到参考图出图验收后再写入视频节点。
5. 首轮核对：逐字核对 + 时长/反碎化；核对器不通过不许 `complete_task_step('review')`。
6. 锚点与引用收尾：站位锚/音色锚按需；回填分镜引用；锚点对账与续镜闭合。
7. 规划完成：进入生成，不做整包方案确认，不一次性索取生成授权。
