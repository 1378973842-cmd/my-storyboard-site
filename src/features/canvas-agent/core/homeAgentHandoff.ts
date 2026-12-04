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

export const HOME_AGENT_LAUNCH_TTL_MS = 60_000;

let pendingLaunch: { payload: HomeAgentLaunchPayload; createdAt: number } | null = null;

/** 单次内存交接：base64 附件不进入 sessionStorage，只交给当前页面运行时。 */
export function setPendingHomeAgentLaunch(payload: HomeAgentLaunchPayload, now = Date.now()): void {
  pendingLaunch = {
    payload: {
      ...payload,
      canvasId: String(payload.canvasId || '').trim(),
      prompt: String(payload.prompt || ''),
      attachments: Array.isArray(payload.attachments) ? payload.attachments.slice() : undefined,
    },
    createdAt: Number.isFinite(now) ? now : Date.now(),
  };
}

export function consumePendingHomeAgentLaunch(canvasId: string, now = Date.now()): HomeAgentLaunchPayload | null {
  if (!pendingLaunch) return null;
  if (now - pendingLaunch.createdAt > HOME_AGENT_LAUNCH_TTL_MS) {
    pendingLaunch = null;
    return null;
  }
  const wanted = String(canvasId || '').trim();
  if (!wanted || pendingLaunch.payload.canvasId !== wanted) return null;
  const payload = pendingLaunch.payload;
  pendingLaunch = null;
  return payload;
}

export function clearPendingHomeAgentLaunch(): void {
  pendingLaunch = null;
}
