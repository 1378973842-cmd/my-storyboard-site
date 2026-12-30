import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronRight, Circle, CircleAlert, FileText, Image as ImageIcon, ListTree, LocateFixed, Play, Video, X } from 'lucide-react';
import type { AgentToolLog, AgentToolMedia } from '../types';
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
  media?: AgentToolMedia[];
  nodes?: AgentToolLog['nodes'];
  state: 'running' | 'queued' | 'done' | 'failed' | 'dismissed';
};

export function summarizeActivitySteps(logs?: ActivityStep[]): {
  steps: ActivityStep[];
  doneCount: number;
  runningStep: ActivityStep | null;
} {
  const stepById = new Map<string, ActivityStep>();
  let fallbackIndex = 0;
  for (const item of logs || []) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || `step-${fallbackIndex}`);
    fallbackIndex += 1;
    if (item.state === 'dismissed') {
      stepById.delete(id);
      continue;
    }
    const label = String(item.label || '').trim();
    if (!label) continue;
    stepById.set(id, { ...item, id, label });
  }
  // 仅合并连续成功的整图读取与验收。失败、裁切、其他工具仍按原顺序独立展示。
  const steps: ActivityStep[] = [];
  let reading: ActivityStep | undefined;
  const seen = new Set<string>();
  for (const step of stepById.values()) {
    if (step.state !== 'done' || (step.name !== 'view_image' && step.name !== 'confirm_character_anchor')
      || !step.media?.length || !step.media.every(item => item.kind === 'image')) {
      reading = undefined;
      steps.push(step);
      continue;
    }
    if (!reading) {
      seen.clear();
      reading = { ...step, media: [] };
      steps.push(reading);
    }
    for (const item of step.media) {
      const key = JSON.stringify([item.nodeId, item.url]);
      if (!seen.has(key)) reading.media!.push(item);
      seen.add(key);
    }
    reading.label = '已读取 ' + reading.media!.length + ' 张图片';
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
  onLocateNode,
  children,
}: {
  text: string;
  isStreaming?: boolean;
  previewText?: string;
  steps?: ActivityStep[];
  onLocateNode?: (id: string) => void;
  children?: ReactNode;
}) {
  const hasThinking = Boolean(String(text || '').trim());
  const summary = summarizeActivitySteps(steps);
  const [expanded, setExpanded] = useState(false);
  if (!hasThinking && !summary.steps.length) return null;
  const liveTools = isStreaming && summary.steps.length > 0;
  const showActivity = isStreaming && (!liveTools || summary.runningStep !== null);
  const resolvedPreview = isStreaming && !liveTools
    ? (previewText !== undefined ? previewText : extractThinkingPreview(text))
    : '';
  const doneSummaryLabel = summary.steps.length
    ? `查看执行过程 · ${summary.steps.length} 步`
    : '查看思考过程';
  return (
    <details className={`canvas-agent-turn-label${isStreaming ? ' is-streaming' : ''}`}
      onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary style={{ minWidth: 0 }}>
        {showActivity ? (
          <>
            <SparkleGlyph />
            <span className="canvas-agent-thinking-title canvas-agent-shimmer-text" style={liveTools ? { flexShrink: 1 } : undefined}>
              {summary.runningStep && !expanded ? summary.runningStep.label
                : liveTools ? `正在执行 · ${summary.steps.length} 步` : '正在思考'}
            </span>
            {!summary.runningStep && resolvedPreview ? (
              <span className="canvas-agent-thinking-preview">{resolvedPreview}</span>
            ) : null}
          </>
        ) : (
          <>
            <ListTree size={13} strokeWidth={1.5} aria-hidden="true" />
            <span>{doneSummaryLabel}</span>
          </>
        )}
      </summary>
      {summary.steps.length ? (
        <ul className="canvas-agent-activity-list">
          {summary.steps.map((step) => (
            <li key={step.id} className={`canvas-agent-activity-item is-${step.state}`}>
              <span className="canvas-agent-activity-mark" role="img"
                aria-label={step.state === 'done' ? '已执行' : step.state === 'failed' ? '失败' : step.state === 'queued' ? '排队中' : '运行中'}>
                {step.state === 'running' ? (
                  <SparkleGlyph small />
                ) : step.state === 'failed' ? <CircleAlert size={13} />
                  : step.state === 'queued' ? <Circle size={7} /> : <Check size={13} />}
              </span>
              <div className="canvas-agent-activity-label">
                {step.media?.length
                  ? <StepMedia label={step.label} media={step.media} onLocateNode={onLocateNode} />
                  : step.label}
                {step.nodes?.length ? (
                  <div className="canvas-agent-step-nodes">
                    {step.nodes.map(node => (
                      <button type="button" className="canvas-agent-ref-pill" key={node.id}
                        title={node.title} disabled={!onLocateNode} onClick={() => onLocateNode?.(node.id)}>
                        {node.type === 'video' ? <Play aria-hidden="true" />
                          : <MediaKindIcon kind={isSavedTextNode(node.type) ? 'text' : 'image'} />}
                        <span>{node.title || (node.type === 'video' ? '视频节点' : isSavedTextNode(node.type) ? '文本节点' : '图片节点')}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {hasThinking && summary.steps.length ? (
        <details className="canvas-agent-trace-thinking">
          <summary>查看思考过程</summary>
          {children}
        </details>
      ) : hasThinking ? children : null}
    </details>
  );
}

export function GeneratedImageStrip({ batch, onLocateNode }: {
  batch: { total: number; media: AgentToolMedia[] };
  onLocateNode?: (id: string) => void;
}) {
  if (!batch.media.length) return null;
  return (
    <div className="canvas-agent-generated-images">
      <StepMedia label={`图片已生成 ${batch.media.length}/${batch.total}`} media={batch.media} onLocateNode={onLocateNode} />
    </div>
  );
}

function StepMedia({ label, media, onLocateNode }: {
  label: string;
  media: AgentToolMedia[];
  onLocateNode?: (id: string) => void;
}) {
  const [preview, setPreview] = useState<AgentToolMedia | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (preview) dialog.current?.showModal();
  }, [preview]);
  const kind = media[0].kind;
  const detail = kind === 'crop' ? '局部放大'
    : kind === 'contact_sheet' ? '视频接触表'
    : kind === 'video_frame' ? `${media.length} 帧`
    : /^(已读取 |图片已生成 )/.test(label) ? '' : `${media.length} 张图`;
  const caption = (item: AgentToolMedia) => [
    item.label || label, item.timestampSec != null ? `${item.timestampSec.toFixed(2)} 秒` : '',
  ].filter(Boolean).join(' · ');
  return (
    <details className="canvas-agent-step-media" open>
      <summary>
        <span>{label}{detail && ' · ' + detail}</span>
        <ChevronRight size={12} aria-hidden="true" />
      </summary>
      <div className="canvas-agent-step-strip">
        {media.map((item, index) => (
          <button type="button" key={index} title={caption(item)} onClick={() => setPreview(item)}>
            <img src={item.url} loading="lazy" referrerPolicy="no-referrer" alt={caption(item)} />
            {item.timestampSec != null && <span>{item.timestampSec.toFixed(2)}s</span>}
          </button>
        ))}
      </div>
      {preview && (
        <dialog ref={dialog} className="canvas-agent-media-lightbox" aria-label={caption(preview)}
          onKeyDown={(event) => event.stopPropagation()}
          onClose={() => setPreview(null)}
          onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
          <img src={preview.url} alt={caption(preview)} referrerPolicy="no-referrer" />
          <div>
            <span>{caption(preview)}</span>
            {preview.nodeId && onLocateNode && (
              <button type="button" onClick={() => {
                dialog.current?.close();
                if (preview.nodeId) onLocateNode(preview.nodeId);
              }}><LocateFixed size={14} />定位到画布节点</button>
            )}
            <button type="button" aria-label="关闭预览" onClick={() => dialog.current?.close()}><X size={16} /></button>
          </div>
        </dialog>
      )}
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
