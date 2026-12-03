export const HOME_AGENT_LAUNCH_EVENT = 'canvas-agent:launch-from-home';

export type HomeAgentAttachment = {
  id: string;
  name: string;
  url: string;
  media: 'image' | 'video';
};

export type HomeAgentScriptMention = {
  id: string;
  title: string;
  type: string;
  thumb?: string;
  preview?: string;
};

export type HomeAgentLaunchPayload = {
  canvasId: string;
  prompt: string;
  skillId?: string;
  agentModel?: string;
  attachments?: HomeAgentAttachment[];
  scriptMention?: HomeAgentScriptMention;
};

let pendingLaunch: HomeAgentLaunchPayload | null = null;

/** 单次内存交接：base64 附件不进入 sessionStorage，只交给当前页面运行时。 */
export function setPendingHomeAgentLaunch(payload: HomeAgentLaunchPayload): void {
  pendingLaunch = {
    ...payload,
    canvasId: String(payload.canvasId || '').trim(),
    prompt: String(payload.prompt || ''),
    attachments: Array.isArray(payload.attachments) ? payload.attachments.slice() : undefined,
  };
}

export function consumePendingHomeAgentLaunch(canvasId: string): HomeAgentLaunchPayload | null {
  const wanted = String(canvasId || '').trim();
  if (!pendingLaunch || !wanted || pendingLaunch.canvasId !== wanted) return null;
  const payload = pendingLaunch;
  pendingLaunch = null;
  return payload;
}
