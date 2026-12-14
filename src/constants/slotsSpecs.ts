import type {
  SlotsAssetCategory,
  SlotsAssetNode,
  SlotsHudMaskKind,
  SlotsLayoutPreset,
  SlotsRect,
  SlotsViewMode,
} from '../types/slots';

/** 商业横屏 Slots 机台主画布与参考出血像素规范 */
export const SLOTS_CANVAS_SPEC = {
  width: 1960,
  height: 1200,
  master: { width: 1960, height: 1200 },
  bleed: { width: 2300, height: 1360 },
  cell: { width: 173, height: 157 },
} as const;

export const SLOTS_DEFAULT_HUD_PATHS = {
  topBarUrl: '/slots-hud/top-bar.png',
  bottomBarUrl: '/slots-hud/bottom-bar.png',
} as const;

export const SLOTS_IPHONE_CROP_BANDS = {
  top: { x: 0, y: 0, width: 1960, height: 149 },
  bottom: { x: 0, y: 1050, width: 1960, height: 150 },
} as const;

export const SLOTS_CATEGORY_BASE_ZINDEX: Record<SlotsAssetCategory, number> = {
  bg: 100,
  frame: 200,
  header: 300,
  side_widget: 400,
  symbol: 500,
  popup_wheel: 600,
};

export const SLOTS_VIEW_MODE_LABELS: Record<SlotsViewMode, string> = {
  base: 'Base 主游戏',
  free_spin: 'Free Spin',
  wheel: 'Wheel 转盘',
  popup: 'Popup 弹窗',
};

export const SLOTS_LAYOUT_PRESET_LABELS: Record<SlotsLayoutPreset, string> = {
  left_5x3_with_side: '左偏 5×3 + 右侧收集塔',
  center_5x3: '居中 5×3 标准盘面',
  fs_6x5_expanded: 'FS 6×5 扩展大网格',
  fs_split_jp_stash: 'FS 5×3 分裂 JP 奖池',
  wheel_standard: '标准大转盘布局',
};

export const SLOTS_HUD_MASK_LABELS: Record<SlotsHudMaskKind, string> = {
  ipad: 'iPad UI 栏',
  iphone: 'iPhone 安全裁切',
  activity_icons: '活动挂件避让',
  popup_safe: '弹窗安全边界',
};

export const SLOTS_VIEW_DEFAULT_PRESET: Record<SlotsViewMode, SlotsLayoutPreset> = {
  base: 'left_5x3_with_side',
  free_spin: 'fs_6x5_expanded',
  wheel: 'wheel_standard',
  popup: 'center_5x3',
};

export const SLOTS_ASSET_CATEGORIES: Array<{
  id: SlotsAssetCategory;
  label: string;
  psdFolderHint: string;
}> = [
  { id: 'bg', label: '背景场景', psdFolderHint: '背景' },
  { id: 'frame', label: '转轮框', psdFolderHint: '普通转 / fs_面板' },
  { id: 'header', label: '顶冠与 JP', psdFolderHint: '普通转' },
  { id: 'symbol', label: '棋盘符号 Icon', psdFolderHint: 'icon' },
  { id: 'side_widget', label: '侧边收集挂件', psdFolderHint: '普通转' },
  { id: 'popup_wheel', label: '转盘与弹窗', psdFolderHint: '转盘 / 各类弹窗' },
];

/** 商业横屏 Slots 机台各设备与挂件 HUD 遮罩规范（基于 1960×1200 主画布坐标系） */
export const SLOTS_HUD_MASKS: {
  ipad: { top: SlotsRect; bottom: SlotsRect };
  iphone: { top: SlotsRect; bottom: SlotsRect };
  activity_icons: { left: SlotsRect; right: SlotsRect };
  popup_safe: { outer: SlotsRect; settlement: SlotsRect };
} = {
  ipad: {
    top: { x: 0, y: 0, width: 1960, height: 96, label: 'iPad 顶部平台栏' },
    bottom: { x: 0, y: 1051, width: 1960, height: 149, label: 'iPad 底部 Spin 栏' },
  },
  iphone: {
    top: { x: 0, y: 149, width: 1960, height: 98, label: 'iPhone 顶部遮挡' },
    bottom: { x: 0, y: 901, width: 1960, height: 149, label: 'iPhone 底部遮挡' },
  },
  activity_icons: {
    left: { x: 187, y: 267, width: 150, height: 624, label: '左侧活动挂件避让区' },
    right: { x: 1648, y: 268, width: 127, height: 621, label: '右侧活动挂件避让区' },
  },
  popup_safe: {
    outer: { x: 178, y: 144, width: 1604, height: 911, label: '弹窗安全边界' },
    settlement: { x: 226, y: 188, width: 1508, height: 822, label: '结算面板范围' },
  },
};

/** 5 套主流 Slots 布局的像素级参考线框 */
export const SLOTS_LAYOUT_GUIDES: Record<SlotsLayoutPreset, SlotsRect[]> = {
  left_5x3_with_side: [
    { x: 381, y: 365, width: 939, height: 557, label: '5×3 左偏转轮' },
    { x: 337, y: 236, width: 1017, height: 185, label: '顶部 JP 区' },
    { x: 1353, y: 191, width: 303, height: 845, label: '右侧 3 层收集塔' },
  ],
  center_5x3: [
    { x: 538, y: 363, width: 886, height: 490, label: '5×3 居中转轮' },
    { x: 434, y: 236, width: 1092, height: 120, label: '顶部 JP 区' },
  ],
  fs_6x5_expanded: [
    { x: 504, y: 248, width: 802, height: 794, label: 'FS 6×5 扩展网格(80%)' },
    { x: 267, y: 307, width: 243, height: 519, label: '左侧次数提示区' },
  ],
  fs_split_jp_stash: [
    { x: 352, y: 325, width: 987, height: 615, label: 'FS 5×3 转轮' },
    { x: 630, y: 196, width: 430, height: 167, label: '中央累计奖池' },
    { x: 262, y: 358, width: 120, height: 158, label: '左侧 Free Games 牌' },
  ],
  wheel_standard: [
    { x: 491, y: 242, width: 728, height: 729, label: '大转盘圆形盘面' },
    { x: 1407, y: 154, width: 308, height: 869, label: '右侧 JP 与规则栏' },
  ],
};

function makeCellBounds(col: number, row: number, label: string): SlotsRect {
  const { width, height } = SLOTS_CANVAS_SPEC.cell;
  return {
    x: 396 + col * 184,
    y: 382 + row * 170,
    width,
    height,
    label,
  };
}

/** 根据所选转轮布局预设自动推算第 index 个 1×1 符号的标准坐标与宽高 */
export function computeSymbolGridBounds(preset: SlotsLayoutPreset, index: number): SlotsRect {
  const reelRect =
    preset === 'wheel_standard'
      ? SLOTS_LAYOUT_GUIDES.center_5x3[0]
      : SLOTS_LAYOUT_GUIDES[preset]?.[0] || SLOTS_LAYOUT_GUIDES.left_5x3_with_side[0];
  const cols = 5;
  const rows = preset === 'fs_6x5_expanded' ? 6 : 3;
  const safeIdx = Math.max(0, Math.floor(index));
  const col = safeIdx % cols;
  const row = Math.floor(safeIdx / cols) % rows;
  const cellW = reelRect.width / cols;
  const cellH = reelRect.height / rows;
  const width = Math.max(48, Math.round(cellW * 0.92));
  const height = Math.max(48, Math.round(cellH * 0.85));
  const x = Math.round(reelRect.x + col * cellW + (cellW - width) / 2);
  const y = Math.round(reelRect.y + row * cellH + (cellH - height) / 2);
  return { x, y, width, height };
}

/** 创建 6 大分类标准 Slots 机台资产清单（NB3 14 档比例严格对齐，含递增 zIndex） */
export function createDefaultSlotsAssets(): SlotsAssetNode[] {
  const raw: Array<Omit<SlotsAssetNode, 'zIndex'>> = [
    // 1. 背景
    {
      id: 'bg_base',
      category: 'bg',
      name: 'Base 主背景',
      psdFolder: '背景',
      viewModes: ['base', 'wheel', 'popup'],
      targetBounds: { x: 0, y: 0, width: 1960, height: 1200, label: 'Base 全屏背景' },
      aspectRatio: '16:9',
      transparentBackground: false,
      prompt: '横版商业 Slot 游戏 Base 模式宏大主背景，中景留足暗部与空气感给 5×3 转轮框，高饱和宝石与金属氛围光，电影级精细插画。',
      variants: [],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },
    {
      id: 'bg_fs',
      category: 'bg',
      name: 'Free Spin 变身背景',
      psdFolder: '背景',
      viewModes: ['free_spin'],
      targetBounds: { x: 0, y: 0, width: 1960, height: 1200, label: 'FS 全屏背景' },
      aspectRatio: '16:9',
      transparentBackground: false,
      prompt: '与 Base 主背景同世界观但进入狂欢/暴走夜色或熔金能量的 Free Spin 高潮背景，情绪更强烈，中央保留清晰视觉落脚点。',
      variants: [],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },

    // 2. 转轮框
    {
      id: 'frame_base_5x3',
      category: 'frame',
      name: 'Base 5×3 转轮框',
      psdFolder: '普通转',
      viewModes: ['base'],
      targetBounds: { x: 381, y: 365, width: 939, height: 557, label: '5×3 左偏转轮框' },
      aspectRatio: '16:9',
      transparentBackground: true,
      prompt: '独立悬浮的横版 5×3 老虎机转轮外框，雕花镀金金属边框配主题宝石铆钉，内部棋盘格暗底微透，纯透明背景，正面正视平视角。',
      variants: [],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },
    {
      id: 'frame_fs_panel',
      category: 'frame',
      name: 'FS 扩展转轮框',
      psdFolder: 'fs_面板',
      viewModes: ['free_spin'],
      targetBounds: { x: 504, y: 248, width: 802, height: 794, label: 'FS 6×5 扩展框架' },
      aspectRatio: '1:1',
      transparentBackground: true,
      prompt: 'Free Spin 模式专属华丽加高转轮外框，燃金/流光能量边框装饰，纯透明背景，正视无透视畸变。',
      variants: [],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },

    // 3. 顶冠与 JP
    {
      id: 'header_crown',
      category: 'header',
      name: '顶冠装饰牌',
      psdFolder: '普通转',
      viewModes: ['base', 'free_spin'],
      targetBounds: { x: 510, y: 120, width: 672, height: 140, label: '顶部主视觉装饰牌' },
      aspectRatio: '4:1',
      transparentBackground: true,
      prompt: '横幅式老虎机顶冠雕花牌匾组件，纯透明背景，正面正视，质感金属立体浮雕与微发光纹路，无文字乱码。',
      variants: [],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },
    {
      id: 'header_jackpot',
      category: 'header',
      name: 'Jackpot 奖池栏',
      psdFolder: '普通转',
      viewModes: ['base', 'free_spin', 'wheel'],
      targetBounds: { x: 337, y: 236, width: 1017, height: 185, label: '顶部 JP 奖池栏' },
      aspectRatio: '4:1',
      transparentBackground: true,
      prompt: '横排四档 Jackpot（Grand/Major/Minor/Mini）空心 UI 奖池底座牌组，金属镶边红蓝紫绿宝石底槽，不带数字占位，纯透明背景正视图。',
      variants: [],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },

    // 4. 棋盘符号 Icon
    {
      id: 'sym_high_1',
      category: 'symbol',
      name: 'High 1（核心主角符号）',
      psdFolder: 'icon',
      viewModes: ['base', 'free_spin'],
      targetBounds: makeCellBounds(0, 0, 'High 1'),
      aspectRatio: '1:1',
      transparentBackground: true,
      prompt: '欧美商业 Slots 游戏核心高赔率主角色符号（High 1），半身正面微侧定格，华丽金属护框与宝石光泽，纯透明背景，173×157 格内居中饱满。',
      variants: [
        { id: 'default', label: '标准态' },
        { id: 'gold', label: '_gold 黄金进化态', prompt: '在 High 1 原造型基础上全面镀金进化（Gold Variant），通体流金纹理与金色高光边缘，纯透明背景。' },
      ],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },
    {
      id: 'sym_high_2',
      category: 'symbol',
      name: 'High 2（高价值道具/角色）',
      psdFolder: 'icon',
      viewModes: ['base', 'free_spin'],
      targetBounds: makeCellBounds(1, 0, 'High 2'),
      aspectRatio: '1:1',
      transparentBackground: true,
      prompt: '商业 Slots 游戏高赔率符号（High 2），鲜明主题配色区分 High 1，厚涂游戏美术质感，高对比光影，纯透明背景。',
      variants: [
        { id: 'default', label: '标准态' },
        { id: 'gold', label: '_gold 黄金进化态', prompt: 'High 2 符号黄金进化版（_gold），镶嵌璀璨金边与耀金材质，纯透明背景。' },
      ],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },
    {
      id: 'sym_high_3',
      category: 'symbol',
      name: 'High 3（高价值神兽/徽章）',
      psdFolder: 'icon',
      viewModes: ['base', 'free_spin'],
      targetBounds: makeCellBounds(2, 0, 'High 3'),
      aspectRatio: '1:1',
      transparentBackground: true,
      prompt: '商业 Slots 游戏高赔率符号（High 3），轮廓剪影清晰易辨识，强高光材质渲染，纯透明背景。',
      variants: [
        { id: 'default', label: '标准态' },
        { id: 'gold', label: '_gold 黄金进化态', prompt: 'High 3 符号黄金进化版（_gold），纯金浮雕光效，纯透明背景。' },
      ],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },
    {
      id: 'sym_med_1',
      category: 'symbol',
      name: 'Med 1（中价值图标）',
      psdFolder: 'icon',
      viewModes: ['base', 'free_spin'],
      targetBounds: makeCellBounds(3, 0, 'Med 1'),
      aspectRatio: '1:1',
      transparentBackground: true,
      prompt: '商业 Slots 游戏中赔率道具图标（Med 1），主题器物特写，立体厚涂质感，明快清晰轮廓，纯透明背景。',
      variants: [],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },
    {
      id: 'sym_med_2',
      category: 'symbol',
      name: 'Med 2（中价值图标）',
      psdFolder: 'icon',
      viewModes: ['base', 'free_spin'],
      targetBounds: makeCellBounds(4, 0, 'Med 2'),
      aspectRatio: '1:1',
      transparentBackground: true,
      prompt: '商业 Slots 游戏中赔率道具图标（Med 2），宝石/器物材质区别于 Med 1，高饱和游戏图标渲染，纯透明背景。',
      variants: [],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },
    {
      id: 'sym_med_3',
      category: 'symbol',
      name: 'Med 3（中价值图标）',
      psdFolder: 'icon',
      viewModes: ['base', 'free_spin'],
      targetBounds: makeCellBounds(0, 1, 'Med 3'),
      aspectRatio: '1:1',
      transparentBackground: true,
      prompt: '商业 Slots 游戏中赔率道具图标（Med 3），紧凑居中构图，清晰高光切面，纯透明背景。',
      variants: [],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },
    ...(['A', 'K', 'Q', 'J', '10'] as const).map((rank, idx) => ({
      id: `sym_low_${rank.toLowerCase()}`,
      category: 'symbol' as const,
      name: `Low ${rank}`,
      psdFolder: 'icon',
      viewModes: ['base', 'free_spin'] as SlotsViewMode[],
      targetBounds: makeCellBounds(idx % 5, 2, `Low ${rank}`),
      aspectRatio: '1:1',
      transparentBackground: true,
      prompt: `欧美 Slots 扑克低阶符号字母“${rank}”，定制主题立体字体雕刻，斜切倒角金属镶边与宝石质感内填，大字号极简清晰，纯透明背景。`,
      variants: [],
      history: [],
      visible: true,
      approved: false,
      status: 'idle' as const,
    })),
    {
      id: 'sym_wild_1x3',
      category: 'symbol',
      name: '1×3 竖版 Wild',
      psdFolder: 'icon',
      viewModes: ['base', 'free_spin'],
      targetBounds: { x: 764, y: 382, width: 173, height: 471, label: '1×3 竖版 Wild' },
      aspectRatio: '9:16',
      transparentBackground: true,
      prompt: '1×3 纵跨整列的长条 Wild 百搭符号，主题视觉图腾+华丽金色“WILD”立体艺术字居底，强视觉张力，纯透明背景。',
      variants: [],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },
    {
      id: 'sym_bonus_1',
      category: 'symbol',
      name: 'Bonus 1（主触发符号）',
      psdFolder: 'icon',
      viewModes: ['base', 'free_spin'],
      targetBounds: makeCellBounds(1, 1, 'Bonus 1'),
      aspectRatio: '1:1',
      transparentBackground: true,
      prompt: 'Slots 核心触发符号 Bonus 1，带“BONUS”金色立体徽章底字与核心主题图腾，光芒四射质感，纯透明背景。',
      variants: [],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },
    {
      id: 'sym_bonus_2',
      category: 'symbol',
      name: 'Bonus 2（功能符号）',
      psdFolder: 'icon',
      viewModes: ['base', 'free_spin'],
      targetBounds: makeCellBounds(2, 1, 'Bonus 2'),
      aspectRatio: '1:1',
      transparentBackground: true,
      prompt: 'Slots 功能触发符号 Bonus 2，翡翠/霓虹能量区别于 Bonus 1，高清立体渲染，纯透明背景。',
      variants: [],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },
    {
      id: 'sym_bonus_3',
      category: 'symbol',
      name: 'Bonus 3（Scatter/特殊符号）',
      psdFolder: 'icon',
      viewModes: ['base', 'free_spin'],
      targetBounds: makeCellBounds(3, 1, 'Bonus 3'),
      aspectRatio: '1:1',
      transparentBackground: true,
      prompt: 'Slots 特殊 Scatter / Bonus 3 符号，炫彩紫金光芒核心与精密机械/魔法镶框，纯透明背景。',
      variants: [],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },
    {
      id: 'sym_link_1x1',
      category: 'symbol',
      name: 'Link 收集符号（1×1 / 合体）',
      psdFolder: 'icon',
      viewModes: ['base', 'free_spin'],
      targetBounds: makeCellBounds(4, 1, 'Link 1×1'),
      aspectRatio: '1:1',
      transparentBackground: true,
      prompt: 'Hold & Win / Link 金币或能量球收集符号（1×1），中心留出足够暗区以便叠加数值文字，纯透明背景。',
      variants: [
        { id: '1x1', label: '1×1 单格' },
        { id: '2x2', label: '2×2 巨型符号', prompt: 'Link 收集符号 2×2 合体巨型版，更繁复的镀金浮雕与能量波纹细节，纯透明背景。' },
        { id: '3x3', label: '3×3 超级符号', prompt: 'Link 收集符号 3×3 超级合体版，满屏威慑力宝石金冠细节，纯透明背景。' },
        { id: '3x5', label: '3×5 满屏巨兽', prompt: 'Link 收集符号 3×5 全盘巨型展开版本，极致金属与魔法能量细节，纯透明背景。' },
      ],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },

    // 5. 侧边收集挂件
    {
      id: 'side_tower_3tier',
      category: 'side_widget',
      name: '右侧 3 层收集塔',
      psdFolder: '普通转',
      viewModes: ['base'],
      targetBounds: { x: 1353, y: 191, width: 303, height: 845, label: '右侧 3 层收集塔' },
      aspectRatio: '9:16',
      transparentBackground: true,
      prompt: '竖版三层垂直叠放的 Slots 侧边收集塔容器（三格独立蓄力槽+底部基座），主题雕花金属构造，纯透明背景正视图。',
      variants: [
        { id: 'stage_1', label: '阶段 1（初始态）' },
        { id: 'stage_2', label: '阶段 2（微亮蓄力）', prompt: '右侧 3 层收集塔第 2 阶段蓄力状态，中下层槽位开始充能发光，纯透明背景。' },
        { id: 'stage_3', label: '阶段 3（高能预警）', prompt: '右侧 3 层收集塔第 3 阶段高能态，三层能量溢出强烈金/青光效，纯透明背景。' },
        { id: 'stage_4', label: '阶段 4（满槽爆发）', prompt: '右侧 3 层收集塔第 4 阶段满格暴走触发态，炽烈能量焰环绕全塔，纯透明背景。' },
      ],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },

    // 6. 转盘与弹窗
    {
      id: 'wheel_main_disc',
      category: 'popup_wheel',
      name: '大转盘圆形盘面',
      psdFolder: '转盘',
      viewModes: ['wheel'],
      targetBounds: { x: 491, y: 242, width: 728, height: 729, label: '大转盘圆形盘面' },
      aspectRatio: '1:1',
      transparentBackground: true,
      prompt: '商业 Slots 大转盘圆形轮盘本体，多格彩金扇区区分明确（红/蓝/紫/金）+ 顶部黄金指针与中心宝石轮毂，空白扇区不写乱码文字，纯透明背景正视图。',
      variants: [],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },
    {
      id: 'popup_settlement_frame',
      category: 'popup_wheel',
      name: '结算弹窗底框',
      psdFolder: '各类弹窗',
      viewModes: ['popup'],
      targetBounds: { x: 226, y: 188, width: 1508, height: 822, label: '结算弹窗底框' },
      aspectRatio: '16:9',
      transparentBackground: true,
      prompt: '横版 Slots Big Win / 结算弹窗华丽装饰底框，顶部留出主标题匾额区，中央大面积深色半透玻璃底板方便程序叠加动态数字，两侧主题装饰翼，纯透明背景。',
      variants: [],
      history: [],
      visible: true,
      approved: false,
      status: 'idle',
    },
  ];

  const counters: Record<SlotsAssetCategory, number> = { ...SLOTS_CATEGORY_BASE_ZINDEX };
  return raw.map((item) => {
    const zIndex = counters[item.category];
    counters[item.category] = zIndex + 1;
    return {
      ...item,
      zIndex,
    };
  });
}
