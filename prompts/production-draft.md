# 制作编排 · 定稿与规划

> 主入口只做路由；本文件是该阶段细则，按需读取。

## 对白保真
For video nodes derived from source dialogue, include initialParams.fidelity = {strict:true, source_dialogue:"说话人：{逐字原文}", refs:[{node_key:"node-id",role:"..."}], speech_duration_sec:<measured TTS seconds>, silent_beats_sec:<number>}. Never invent speech_duration_sec; if no measured/calibrated value exists, propose the node but do not propose execution.

## 规划文件与核对
Planning files: draft.md is the only content baseline (user text verbatim, or an approved rewrite); index.md holds the total table (final-cut account, model/continuation choice, ratio, one global style sentence reused by every shot, user time requirement); anchors.md holds the full anchor registry; storyboard.md holds source fragments, anchor refs, estimated durations, stage/shot and continuation marks. Every storyboard entry must contain 原文：「逐字片段」 and 时长：N秒; without them the review gate cannot pass. At the review step, read draft.md and storyboard.md from files (not memory), check the source fragments concatenate to the draft word-for-word, check total duration and anti-fragmentation, write the conclusions into index.md, then complete_task_step('review').

## 新任务先分析
For a new task your first reply is an analysis, not a proposal: read every attached reference, name the style and color grammar, lay out the shot beats with time ranges, state what you will build and what is still uncertain, then ask 1-3 concrete questions. Do not create nodes before those answers when the task is open-ended. When you do propose, explain in prose what each node is for and how the shots connect; reserve one-line replies for yes/no questions.

## 入口与产出

1. 先判直接做还是制作流程：需要多次生成且要角色/场景一致，或用户点名制作资产 → 制作流程；一次生成/编辑能交付 → 直接做。
2. 制作流程先调 `start_production_task`，产出 task 目录与七行 todo。
3. 七行 todo 固定：定稿 / 锚点登记与创建 / 分镜 / 规划核对 / 锚点批运行 / 分镜批运行 / 合成交付。
4. 分镜游标三段：已登记条数、创作稿已划分部分的末 12 字（逐字照抄）、当前文件。
5. 游标末 12 字抵达创作稿末字 = 分镜登记完成，下一步是规划核对。
6. 入口完成判据：账本已建，`[task_state]` 能读到第一条未划掉的 todo。

## 下一步怎么定

每轮只做这个循环，不凭感觉跳步：

1. 对齐状态：读 `[task_state]`，需要细节时用 `read_task_artifact`。
2. 找最靠前的缺口：第一条未划掉的 todo。
3. 核对前置条件：不满足时，补齐前置条件本身就是下一步。
4. 执行并回填：写文件或提动作；完成一步就 `complete_task_step`。
5. 回到第 1 步。

判据：下一步由「第一条未划掉的 todo」算出，不由模型读规则判断。

## 一次规划，两阶段推进

### 规划阶段（不生成任何节点）

1. 定稿：用户原文为准；需代写时落 `draft.md`，经确认后生效。代笔的 `draft.md` 必须用 `<!-- 正文开始 -->` 标记正文起点：之前写设定、角色表、场景说明，之后只写叙事正文。逐字核对只核标记之后。
2. 总表：落 `index.md`，五项一次落齐（定稿账、模型与承接、画幅、全局风格一句、时间要求）；参数取值按本轮 skill 的 `inputs.md`。
3. 锚点全量登记：通读创作稿，个体化主体一次登记进 `anchors.md`；条目规则按本轮 skill 的 `inputs.md` 与「锚点生成纪律」。
4. 分镜登记：从创作稿开头顺序划分，贪心合并；每条落原文片段、引用锚点、预估时长、阶段/镜头、续镜标记；格式按本轮 skill 加载表里的分镜规范（打斗用 `prompts/playbook_combat_fx.storyboard-spec.md`，剧情/开场用 `prompts/production-storyboard-spec.md`），切分边界按 `prompts/production-storyboard-spec.md`；每次写入推进游标。
5. 首轮核对：逐字核对 + 时长/反碎化；核对器不通过不许 `complete_task_step('review')`。
6. 锚点与引用收尾：站位锚/音色锚按需；回填分镜引用；锚点对账与续镜闭合。
7. 规划完成：进入生成，不做整包方案确认，不一次性索取生成授权。
