import type { ReactNode } from 'react';
import { Sparkles } from 'lucide-react';

export function MessageBubble({ role, time, children }: {
  role: 'user' | 'assistant'; time: string; children: ReactNode;
}) {
  return (
    <article className={`canvas-agent-message is-${role}`}>
      <div className="canvas-agent-message-head">
        {role === 'assistant' ? (
          <span className="canvas-agent-avatar is-agent" aria-hidden="true">
            <Sparkles />
          </span>
        ) : null}
        <span className="canvas-agent-message-name">
          {role === 'user' ? 'YOU' : 'Agent'}
        </span>
        <span className="canvas-agent-message-time">{time}</span>
        {role === 'user' ? (
          <span className="canvas-agent-avatar is-user" aria-hidden="true">我</span>
        ) : null}
      </div>
      {children}
    </article>
  );
}

export type TurnStepState = 'done' | 'active' | 'pending' | 'failed';

export type TurnStep = {
  label: string;
  state: TurnStepState;
};

/**
 * 一轮的推进顺序：分析 → 提问 → 提案 → 节点。
 * 只做展示，状态由调用方从消息/提案/画布现算。
 */
export function TurnTimeline({ steps }: { steps: TurnStep[] }): ReactNode {
  if (steps.length < 2) return null;
  return (
    <ol className="canvas-agent-timeline" aria-label="本轮进度">
      {steps.map((step, index) => (
        <li key={`${step.label}-${index}`} className={`is-${step.state}`}>
          <span className="canvas-agent-timeline-dot" aria-hidden="true" />
          <span className="canvas-agent-timeline-label">{step.label}</span>
        </li>
      ))}
    </ol>
  );
}
