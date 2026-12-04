export interface GlobalAssets {
  scenes: {
    description: string;
    image_url?: string;
    image_history?: string[];
  }[];
}

export interface ReferenceImage {
  id: string;
  url: string; // base64 or blob url
  name: string;
  type: 'character' | 'scene';
}

export interface Storyboard {
  shot_number: string;
  summary: string;
  director_notes: string;
  image_prompt: string;
  video_prompt: string;
  image_url?: string;
  image_history?: string[];
  is_loading_image?: boolean;
  image_size?: ImageSize;
  aspect_ratio?: AspectRatio;
  // Detail fields
  dialogue?: string;
  shot_type?: string;
  lens?: string;
  frame_depth?: string;
  movement?: string;
  character?: string;
  mood?: string;
  /** 导演台导出的运镜参考视频（blob/data URL） */
  camera_move_url?: string;
}

export interface GenerationResponse {
  global_assets: GlobalAssets;
  storyboards: Storyboard[];
  qa_check: string[];
}

export type StyleBase = 'Pixar' | 'Cyberpunk' | 'Realistic' | 'Anime' | 'Cinematic';
export type ImageSize = '1K' | '2K' | '4K';
export type AspectRatio = '4:3' | '3:4' | '16:9' | '9:16' | '2:3' | '3:2' | '1:1' | '4:5' | '5:4' | '21:9';

/** RunningHub rhart-image-g-2 宽高比 */
export type RunningHubG2AspectRatio =
  | '1:1'
  | '1:2'
  | '2:1'
  | '1:3'
  | '3:1'
  | '2:3'
  | '3:2'
  | '3:4'
  | '4:3'
  | '4:5'
  | '5:4'
  | '9:16'
  | '16:9'
  | '21:9'
  | '9:21';

/** 日间：高对比、浅色底；夜间：深色底、降低刺眼 */
export type UiTheme = 'light' | 'dark';
export type UiThemePreference = 'system' | 'light' | 'dark';
export const UI_THEME_STORAGE_KEY = 'dreamgrid_ui_theme';
export type SystemNotice = {
  id: string;
  message: string;
  level?: 'success' | 'info' | 'error';
  createdAt: number;
  action?:
    | { type: 'open-main' }
    | { type: 'open-editor' }
    | { type: 'open-nine-grid' }
    | { type: 'open-shot'; shotNumber: string };
};

export interface AppState {
  currentProjectId: string | null;
  projectTitle: string;
  context: string;
  script: string;
  selectedStyle: StyleBase;
  imageSize: ImageSize;
  aspectRatio: AspectRatio;
  isGeneratingScript: boolean;
  data: GenerationResponse | null;
  references: ReferenceImage[];
  selectedShotNumber: string | null;
  uiThemePreference: UiThemePreference;
  uiTheme: UiTheme;
  setUiThemePreference: (pref: UiThemePreference) => void;
  imageEditor: {
    isOpen: boolean;
    target:
      | { kind: 'reference'; id: string; url: string; title?: string }
      | { kind: 'shot'; shotNumber: string; url: string; title?: string }
      | { kind: 'scene'; sceneIndex: number; url: string; title?: string }
      | null;
  };
  notices: SystemNotice[];

  setCurrentProjectId: (id: string | null) => void;
  setProjectTitle: (title: string) => void;
  setContext: (context: string) => void;
  setScript: (script: string) => void;
  setStyle: (style: StyleBase) => void;
  setImageSize: (size: ImageSize) => void;
  setAspectRatio: (ratio: AspectRatio) => void;
  setGeneratingScript: (val: boolean) => void;
  setData: (data: GenerationResponse | null) => void;
  addReference: (ref: ReferenceImage) => void;
  updateReference: (id: string, url: string) => void;
  updateReferenceName: (id: string, name: string) => void;
  reorderReferences: (startIndex: number, endIndex: number) => void;
  removeReference: (id: string) => void;
  updateStoryboard: (shotNumber: string, updatedShot: Partial<Storyboard>) => void;
  updateStoryboardImage: (shotNumber: string, url: string) => void;
  switchStoryboardImage: (shotNumber: string, url: string) => void;
  updateStoryboardPrompt: (shotNumber: string, type: 'image' | 'video', content: string) => void;
  updateStoryboardParams: (shotNumber: string, params: { image_size?: ImageSize, aspect_ratio?: AspectRatio }) => void;
  setStoryboardLoading: (shotNumber: string, loading: boolean) => void;
  removeStoryboard: (shotNumber: string) => void;
  setSelectedShotNumber: (shotNumber: string | null) => void;
  openImageEditor: (target: NonNullable<AppState['imageEditor']['target']>) => void;
  closeImageEditor: () => void;
  updateGlobalSceneImage: (sceneIndex: number, url: string) => void;
  addNotice: (message: string, level?: SystemNotice['level'], action?: SystemNotice['action']) => void;
  removeNotice: (id: string) => void;
  resetProject: () => void;
}

/** 导演工作台三维坐标（米制场景） */
export type SceneVec3 = [number, number, number];

/** LLM / 外部 JSON 驱动的场景快照（字段可部分提供，未提供则保持 store 原值） */
export interface SceneData {
  camera?: {
    position?: SceneVec3;
    rotation?: SceneVec3;
    fov?: number;
  };
  characters?: SceneDataCharacter[];
}

export interface SceneDataCharacter {
  id: string;
  position?: SceneVec3;
  rotation?: SceneVec3;
  /** 预设姿势：匹配 savedPoses 的 id 或 name */
  posePreset?: string;
}

export function readStoredUiThemePreference(): UiThemePreference {
  try {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(UI_THEME_STORAGE_KEY) : null;
    if (saved === 'system' || saved === 'light' || saved === 'dark') return saved;
  } catch {
    /* ignore */
  }
  return 'dark';
}

export function resolveUiTheme(preference: UiThemePreference): UiTheme {
  if (preference === 'light' || preference === 'dark') return preference;
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
  } catch {
    /* ignore */
  }
  return 'dark';
}

export function readStoredUiTheme(): UiTheme {
  return resolveUiTheme(readStoredUiThemePreference());
}
