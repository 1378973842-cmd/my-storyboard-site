/** Unified ReAct loop classification. Add new tools to exactly one side. */
export const REACT_BREAK_TOOL_NAMES = [
  'create_canvas_nodes',
  'connect_workflow_edges',
  'update_node_config',
  'arrange_canvas_layout',
  'trigger_skill_execution',
  'ask_user',
  'extract_video_frames',
  'composite_video',
] as const;

export const REACT_CONTINUABLE_TOOL_NAMES = [
  'read_task_artifact',
  'read_skill_file',
  'load_skill',
  'get_node_details',
  'view_image',
  'view_video',
  'frame_grid',
  'search_canvas_nodes',
  'search_asset',
  'recall_memory',
  'write_task_artifact',
  'start_production_task',
  'set_next_action',
  'remember_project_fact',
  'complete_task_step',
  'import_library_asset_node',
  'confirm_character_anchor',
  'skill_assistant',
  'save_asset',
  'grounded_search',
] as const;

const breakSet = new Set<string>(REACT_BREAK_TOOL_NAMES);
const continuableSet = new Set<string>(REACT_CONTINUABLE_TOOL_NAMES);

/** run_* 是节点技能：必须离开循环，交给提案/执行审批链路。 */
export function isReactBreakTool(name: string): boolean {
  return breakSet.has(name) || name.startsWith('run_');
}

export function isReactContinuableTool(name: string): boolean {
  return !isReactBreakTool(name) && continuableSet.has(name);
}

export function classifyReactTool(name: string): 'continue' | 'break' | 'unclassified' {
  if (isReactBreakTool(name)) return 'break';
  if (continuableSet.has(name)) return 'continue';
  return 'unclassified';
}
