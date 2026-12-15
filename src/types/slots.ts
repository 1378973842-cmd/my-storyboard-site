export type SlotsViewMode = 'base' | 'free_spin' | 'wheel' | 'popup';

export type SlotsStageDisplayMode = 'board' | 'symbol_matrix';

export type SlotsLayoutPreset =
  | 'left_5x3_with_side'
  | 'center_5x3'
  | 'fs_6x5_expanded'
  | 'fs_split_jp_stash'
  | 'wheel_standard';

export type SlotsHudMaskKind = 'ipad' | 'iphone' | 'activity_icons' | 'popup_safe';

export type SlotsAssetCategory =
  | 'bg'
  | 'frame'
  | 'header'
  | 'symbol'
  | 'side_widget'
  | 'popup_wheel';

export type SlotsRect = {
  x: number;
  y: number;
  width: number;
  height: number;
  label?: string;
};

export type SlotsAssetVariant = {
  id: string;
  label: string;
  imageUrl?: string;
  prompt?: string;
  updatedAt?: number;
};

export type SlotsAssetHistoryItem = {
  id: string;
  imageUrl: string;
  prompt?: string;
  createdAt: number;
  variantId?: string;
};

export type SlotsAssetStatus = 'idle' | 'generating' | 'error';

export type SlotsGuideLine = {
  id: string;
  axis: 'x' | 'y';
  pos: number;
};

export type SlotsHudAssets = {
  topBarUrl: string;
  bottomBarUrl: string;
  showRealHud: boolean;
  hudOpacity: number;
};

export type SlotsExportOptions = {
  includeBgBleed: boolean;
  includeHudGroups: boolean;
};

export type SlotsConceptTrace = {
  imageUrl: string;
  visible: boolean;
  opacity: number;
  placement: 'under' | 'over';
};

export type SlotsAssetNode = {
  id: string;
  category: SlotsAssetCategory;
  name: string;
  psdFolder: string;
  viewModes: SlotsViewMode[];
  targetBounds: SlotsRect;
  aspectRatio: string;
  transparentBackground?: boolean;
  imageUrl?: string;
  referenceImageUrl?: string;
  prompt?: string;
  variants: SlotsAssetVariant[];
  history: SlotsAssetHistoryItem[];
  visible: boolean;
  approved: boolean;
  status: SlotsAssetStatus;
  error?: string;
  zIndex: number;
  isCustom?: boolean;
};
