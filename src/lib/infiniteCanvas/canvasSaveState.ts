export type CanvasSaveState = 'clean' | 'dirty' | 'saving' | 'retrying' | 'conflict' | 'error';
export type CanvasSaveEvent = 'reset' | 'edit' | 'start' | 'retry' | 'confirmed' | 'conflict' | 'fail';

/** 只有重载或明确恢复基准才能离开冲突暂停。旧请求的确认不能放行后续编辑。 */
export function nextCanvasSaveState(
  state: CanvasSaveState, event: CanvasSaveEvent, pending = false,
): CanvasSaveState {
  if (event === 'reset') return 'clean';
  if (state === 'conflict') return state;
  switch (event) {
    case 'edit': return state === 'saving' || state === 'retrying' ? state : 'dirty';
    case 'start': return state === 'retrying' ? state : 'saving';
    case 'retry': return 'retrying';
    case 'confirmed': return pending ? 'dirty' : 'clean';
    case 'conflict': return 'conflict';
    case 'fail': return 'error';
  }
}

/** 兼容旧顶栏的 data-kind 和 is-* 样式。 */
export function canvasSaveKind(state: CanvasSaveState): 'saved' | 'saving' | 'error' {
  if (state === 'clean') return 'saved';
  return state === 'error' || state === 'conflict' ? 'error' : 'saving';
}
