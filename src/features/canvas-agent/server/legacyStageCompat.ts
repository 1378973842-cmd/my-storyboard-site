/**
 * 历史自检兼容层，live 运行态不触发。
 * 仅保留早期打斗确定性流水线与 check.ts 兼容所需的锚点文案/方案构造。
 */
import { readTaskArtifact } from './taskLedger.js';
import { parseStoryboardFragments } from '../core/planCheck.js';

    export const buildCleanAnchorPrompts = (rawBrief: string, rawDraft: string) => {
      const source = `${rawBrief}\n${rawDraft}`.replace(/<!--[\s\S]*?-->/g, '').trim();
      const vsMatch = source.match(/([\u4e00-\u9fa5A-Za-z0-9]{2,8}?)\s*(?:大战|对决|对战|迎战|激战|决战|vs|VS)\s*([\u4e00-\u9fa5A-Za-z0-9]{2,10})/);
      const heroName = vsMatch?.[1]?.replace(/^.*(?:秒|s)\s*/i, '') || '主角（青衫剑修）';
      const opponentName = vsMatch?.[2]?.replace(/(?:的打斗|的战斗|动画|在).*$/, '') || '反派对手（暗黑魔修）';
      const sceneMatch = source.match(/(?:场景在|场景为|位于|在)([\u4e00-\u9fa5A-Za-z0-9、，\s]{2,20}?)(?:中|里|内|展开|激战|对决|，|。|\n|$)/);
      const sceneName = sceneMatch?.[1]?.trim() || '荒凉古修士遗迹（残破石柱与祭坛）';
      return {
        heroName,
        opponentName,
        sceneName,
        protagonistPrompt: `【角色标准三视图设定表】仅限单人：${heroName}。16:9横版，左侧全身正面/侧面/背面三视图（A-pose，中性表情，完整入画），右侧面部表情与法宝武器细节。纯白或浅灰无纹理摄影棚背景，3D国漫仙侠写实渲染。严禁出现对手/第二人物、打斗动作、废墟背景（single character only, plain studio background）。`,
        opponentPrompt: `【角色标准三视图设定表】仅限单人：${opponentName}。16:9横版，左侧全身正面/侧面/背面三视图（自然站姿，威严表情，完整入画），右侧面部细节与标志性武器/骨爪特写。纯白或浅灰无纹理摄影棚背景，3D国漫暗黑仙侠写实渲染。严禁出现主角/第二人物、打斗动作、复杂背景（single character only, plain studio background）。`,
        scenePrompt: `【纯空镜场景概念设计图】${sceneName}。16:9电影级广角大远景空镜，展现宏大环境、倾颓石柱、地面纹理、天际线与体积光影，仙侠电影概念设计质感。画面中严禁出现任何人物/剪影、打斗技能特效、三视图分割线或文字标签（Empty environment only, no humans, no split screen）。`,
      };
    };

    export const formatDirectorOverviewMarkdown = (cid: string, anchorSpecs: { heroName: string; opponentName: string; sceneName: string }) => {
      const draft = readTaskArtifact(cid, 'draft').replace(/<!--\s*正文开始\s*-->/g, '').trim();
      const fragments = parseStoryboardFragments(readTaskArtifact(cid, 'storyboard'));
      const rows = fragments.length
        ? ['| 镜号 | 时长 | 景别与运镜 | 画面叙事 |', '| :--- | :--- | :--- | :--- |',
          ...fragments.map((f, i) => `| SB-0${i + 1} | ${f.duration || 5}s | ${i === 0 ? '大远景 → 中景推进' : i === 1 ? '中近景跟拍 + 环绕' : '特写 → 广角拉远'} | ${f.source} |`)].join('\n')
        : '';
      return [
        '### 🎬 导演方案与视觉定稿',
        draft ? `> ${draft}` : '',
        '',
        '### 🎨 视觉锚点设定规范（3 节点已就绪）',
        `- **主角（${anchorSpecs.heroName}）**：纯白底单人正/侧/背全身三视图 + 面部法宝特写`,
        `- **对手（${anchorSpecs.opponentName}）**：纯白底单人正/侧/背全身三视图 + 武器细节`,
        `- **场景（${anchorSpecs.sceneName}）**：16:9 广角纯空镜，无人物、无三视图分割`,
        ...(rows ? ['', '### 📋 分镜节奏规划表', rows] : []),
        '',
        '已按当前账本准备 3 个锚点节点的运行提案。生成会产生费用，请在下方卡片上批准运行。',
      ].filter(Boolean).join('\n\n');
    };
