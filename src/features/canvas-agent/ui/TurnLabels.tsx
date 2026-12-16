import { useEffect, useState, type ReactNode } from 'react';
import { FileText, Image as ImageIcon, Video } from 'lucide-react';
import { getCanvasSnapshot } from '../core/canvasFacade';
import {
  isSavedTextNode,
  mediaOutputUrls,
  mediaRunState,
  mediaStatusLabel,
  type EffectedNode,
} from '../core/effectLedger';

/**
 * 从流式/完整思考文本中提取最新一行有意义的纯文本摘要（剥离 Markdown 符号）。
 */
export function extractThinkingPreview(thinkingText: string, maxChars = 42): string {
  const raw = String(thinkingText || '');
  if (!raw.trim()) return '';
  const limit = Math.max(8, Math.floor(Number(maxChars) || 42));
  const lines = raw.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    let line = lines[i].trim();
    if (!line) continue;
    line = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/^>\s*/, '')
      .replace(/^(?:[-*+•]|\d+[.)、])\s+/, '')
      .replace(/\*\*|__|`/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!line || /^[#*_\-–—•·.。，,：:;；!！?？]+$/.test(line)) continue;
    return line.length <= limit ? line : `${line.slice(0, limit)}…`;
  }
  return '';
}

export function SparkleGlyph({ small = false }: { small?: boolean }) {
  return (
    <span className={small ? 'canvas-agent-sparkle is-sm' : 'canvas-agent-sparkle'} aria-hidden="true">
      <svg viewBox="0 0 16 16" width="100%" height="100%" aria-hidden="true">
        <path
          d="M8 1.2C8.55 4.85 11.15 7.45 14.8 8C11.15 8.55 8.55 11.15 8 14.8C7.45 11.15 4.85 8.55 1.2 8C4.85 7.45 7.45 4.85 8 1.2Z"
          fill="currentColor"
        />
      </svg>
    </span>
  );
}

export type ActivityStep = {
  id: string;
  name?: string;
  label: string;
  state: 'running' | 'queued' | 'done' | 'failed';
};

export function summarizeActivitySteps(logs?: ActivityStep[]): {
  steps: ActivityStep[];
  doneCount: number;
  runningStep: ActivityStep | null;
} {
  const steps: ActivityStep[] = [];
  const indexById = new Map<string, number>();
  for (const item of logs || []) {
    if (!item || typeof item !== 'object') continue;
    const label = String(item.label || '').trim();
    if (!label) continue;
    const id = String(item.id || `${steps.length}`);
    const normalized: ActivityStep = { ...item, id, label };
    const existingIdx = indexById.get(id);
    if (existingIdx !== undefined) {
      steps[existingIdx] = normalized;
    } else {
      indexById.set(id, steps.length);
      steps.push(normalized);
    }
  }
  let doneCount = 0;
  let runningStep: ActivityStep | null = null;
  for (const step of steps) {
    if (step.state === 'done') doneCount += 1;
    if (step.state === 'running') runningStep = step;
  }
  return { steps, doneCount, runningStep };
}

export function ThinkingFold({
  text,
  isStreaming = false,
  previewText,
  steps,
  children,
}: {
  text: string;
  isStreaming?: boolean;
  previewText?: string;
  steps?: ActivityStep[];
  children?: ReactNode;
}) {
  const hasThinking = Boolean(String(text || '').trim());
  const summary = summarizeActivitySteps(steps);
  if (!hasThinking && !summary.steps.length) return null;
  const resolvedPreview = isStreaming
    ? (previewText !== undefined ? previewText : extractThinkingPreview(text))
    : '';
  const stepTotal = summary.doneCount || summary.steps.length;
  const doneSummaryLabel = summary.steps.length
    ? (hasThinking ? `已完成 ${stepTotal} 步 · 思考过程` : `已完成 ${stepTotal} 步`)
    : '思考过程';
  return (
    <details className={`canvas-agent-turn-label${isStreaming ? ' is-streaming' : ''}`}>
      <summary>
        {isStreaming ? (
          <>
            <SparkleGlyph />
            <span className="canvas-agent-thinking-title canvas-agent-shimmer-text">
              {summary.runningStep ? summary.runningStep.label : '正在思考'}
            </span>
            {!summary.runningStep && resolvedPreview ? (
              <span className="canvas-agent-thinking-preview">{resolvedPreview}</span>
            ) : null}
          </>
        ) : doneSummaryLabel}
      </summary>
      {summary.steps.length ? (
        <ul className="canvas-agent-activity-list">
          {summary.steps.map((step) => (
            <li key={step.id} className={`canvas-agent-activity-item is-${step.state}`}>
              <span className="canvas-agent-activity-mark" aria-hidden="true">
                {step.state === 'running' ? (
                  <SparkleGlyph small />
                ) : step.state === 'failed' ? '×' : '✓'}
              </span>
              <span className="canvas-agent-activity-label">{step.label}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {hasThinking ? children : null}
    </details>
  );
}

type MediaKind = 'image' | 'video' | 'text';

function MediaKindIcon({ kind }: { kind: MediaKind }) {
  if (kind === 'video') return <Video aria-hidden="true" />;
  if (kind === 'text') return <FileText aria-hidden="true" />;
  return <ImageIcon aria-hidden="true" />;
}

export function MediaLabelView({
  label,
  preview,
  error,
  kind = 'image',
}: {
  label: string;
  preview?: string;
  error?: string;
  kind?: MediaKind;
}) {
  const video = Boolean(preview && /\.(mp4|webm|mov|m4v)(\?|$)/i.test(preview));
  return (
    <div className="canvas-agent-turn-label" data-collapsed="false">
      <p>
        <span className="canvas-agent-turn-icon"><MediaKindIcon kind={kind} /></span>
        {label}
      </p>
      {preview && video ? <video className="canvas-agent-turn-thumb" src={preview} muted /> : null}
      {preview && !video ? <img className="canvas-agent-turn-thumb" src={preview} alt="" /> : null}
      {error ? <p className="canvas-agent-turn-error">{error}</p> : null}
    </div>
  );
}

export function EffectLabels({ nodes }: { nodes: EffectedNode[] }) {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const pending = () => nodes.some((item) => {
      if (isSavedTextNode(item.nodeType)) return false;
      const node = getCanvasSnapshot().nodes.find((entry) => entry.id === item.id);
      return mediaRunState(node) === 'created';
    });
    if (!pending()) return undefined;
    const timer = window.setInterval(() => {
      setRevision((value) => value + 1);
      if (!pending()) window.clearInterval(timer);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [nodes, revision]);
  void revision;
  const snapshot = getCanvasSnapshot();
  return (
    <>
      {nodes.map((item) => {
        if (isSavedTextNode(item.nodeType)) {
          return <MediaLabelView key={item.id} label="创作文本已保存" kind="text" />;
        }
        const node = snapshot.nodes.find((entry) => entry.id === item.id);
        const state = mediaRunState(node);
        const raw = node?.agentLastError;
        const error = state === 'failed' && raw && typeof raw === 'object'
          ? String((raw as { message?: unknown }).message || '')
          : '';
        const kind: MediaKind = item.nodeType === 'video'
          ? 'video'
          : item.nodeType === 'text' || item.nodeType === 'prompt' ? 'text' : 'image';
        return (
          <MediaLabelView
            key={item.id}
            label={mediaStatusLabel(item.nodeType, state)}
            preview={state === 'generated' ? mediaOutputUrls(node)[0] : ''}
            error={error}
            kind={kind}
          />
        );
      })}
    </>
  );
}
