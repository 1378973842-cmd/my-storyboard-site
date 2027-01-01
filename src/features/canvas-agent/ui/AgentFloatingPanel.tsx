import {
  Fragment,
  useSyncExternalStore,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type DragEvent as ReactDragEvent,
  type WheelEvent as ReactWheelEvent,
  type SyntheticEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUp,
  BookOpen,
  Box,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  FileText,
  Hand,
  Film,
  Image as ImageIcon,
  ImagePlus,
  LayoutGrid,
  Loader2,
  Maximize2,
  Mic,
  Minimize2,
  MoreHorizontal,
  Paperclip,
  PanelRightClose,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  SquarePen,
  Star,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react';
import { captureCanvasOwner, ownsCanvas, isInfiniteCanvasEditorOpen, waitForSavedTextNode, applyServerCanvasMutation, observeCanvasMutation, getDeprecatedView, subscribeDeprecatedView, setHideDeprecatedNodes, importMediaFilesForAgent } from '../../../lib/infiniteCanvas/canvasEngine.js';
import { CANVAS_GENERATOR_TYPES, approvalNodePreviews, editApprovalParameter, type ApprovalControl, batchApplyChanges, getCanvasSnapshot, locateCanvasNode, nodeLabelsFor, submissionGuard } from '../core/canvasFacade';
import { inferAppliedPlaybookStage } from '../core/stageLedger';
import type { MediaPriceTable } from '../core/mediaPricing';
import { referenceClampLabels } from '../core/referencePrompt';
import { approveRunCard, askUploadReferences, resolveTaskTitle, parseAskAnswer, parseAskAnswers } from '../core/askCard';
import { pendingExecutionFeedback, proposalWaitsForClick } from '../core/proposal';
import {
  deliverProposalDone,
  diskProposalOutcome,
  flushProposalWriteQueue,
  proposalOnReopen,
  runProposalApply,
} from '../core/proposalPersistence';
import { serializeCanvasContext } from '../core/contextSerializer';
import { remainingRunNodes, runNodeIdsOf } from '../core/jobPlan';
import { buildChronologicalHistory, streamCanvasAgent, cancelAgentTurn } from '../core/agentService';
import {
  ackAgentJob,
  deleteAgentConversation,
  getPendingAgentWakeup,
  listAgentConversations,
  listAgentJobs,
  readAgentJob,
  loadAgentConversation,
  persistProposalOutcome,
  postAgentJobObservation,
  renameAgentConversation,
  rollbackProposal as rollbackProposalApi,
  type AgentJobView,
} from '../core/conversationService';
import {
  choiceActions,
  dockTransition,
  selectionPreview,
  type DockBatch,
  mentionCandidates,
  mentionChipToken,
  mentionLook,
  mentionModelCandidates,
  mentionQueryAt,
  historyPieces,
  type ImpactChoice,
  type MentionCandidate,
  type MentionLook,
} from '../core/operatingModel';
import { agentPlaybooks, canvasSkillRegistry } from '../tools/skillRegistry';
import { AGENT_CREATABLE_NODE_TYPES } from '../types';
import type { CanvasNodeSnapshot } from '../types';
import { AskCardView } from './AskCardView';
import { buildAutoWakeSuffix, evaluateAutoWake, isActiveWatchNode, watchManualApprovalTarget } from '../core/autoWake';
import { deliveredVersions, generatedImageResults, mediaRunState, mergeEffectedNodes, type DeliveredVersion } from '../core/effectLedger';
import { composerPlaceholder, firstInQueue, isConversationBusy, nextBusyRetry, nextPanelSend, type BusyRetry } from '../core/conversationUiState';
import { waitForApprovalPreview, advanceExecutionTrace, buildDisplayTurns, findRetrySourceMessage, primaryActionPartId, approvalOutcomeLabel, savedArtifactCards, executionBlocks, latestActiveConversationError, placeProgress, progressCardKey, restoreProgressCards, type ProgressCard, nodeAlreadyRunForApproval, pendingAskDock, progressStatus, runApprovalBusy, shouldAutoExpireRunApproval } from '../core/conversationUiState';
import { replaceNodeTokens } from '../core/displayText';
import { AskPager } from './AskPager';
import { EffectLabels, GeneratedImageStrip, SparkleGlyph, ThinkingFold } from './TurnLabels';
import { MessageBubble, TurnTimeline } from './TurnTimeline';
import { ProposalPreviewCard } from './ProposalPreviewCard';
import { AssistantMarkdown, mediaNodeResolver } from './assistantMarkdown';
import { proposalDefaultOpen, proposalDisplayTier, proposalTimelineStep, proposalTimeLabel, retryRunActions, sortProposalsForDisplay } from './proposalOrder';
import type {
  ActionProposal,
  AgentChatMessage,
  AgentConversation,
  CanvasAgentStreamEvent,
  TaskProgress,
  PromptIndex,
} from '../types';
import type { AskAnswer, AskCard } from '../core/askCard';
import { approvedSubset, expectedApprovalEdit, restoreRunScope, runScopeDigest, runScopeMatches, actionsReleasedForApproval, type RunScope } from '../core/runApproval';
import { settleRunCardAnswer } from '../core/runCardSettlement';
import { AGENT_MODEL_OPTIONS, readStoredAgentModel, writeStoredAgentModel, type AgentModelId } from '../core/agentModelOptions';
import { DgSelect } from '../../../components/DgSelect';
import { HOME_AGENT_LAUNCH_EVENT, clearPendingHomeAgentLaunch, consumePendingHomeAgentLaunch, type HomeAgentLaunchPayload, type HomeAgentScriptMention } from '../core/homeAgentHandoff';
import { syncCanvasBridge, useCanvasBridgeStore } from '../../../stores/useCanvasBridgeStore';
import './canvas-agent.css';

const spring = { type: 'spring' as const, stiffness: 300, damping: 30 };
const APPROVAL_WAITING_LABEL = ['等待', '确认'].join('');

function TaskProgressCard({ progress, running }: { progress: TaskProgress; running: boolean }) {
  const status = progressStatus(progress, running);
  const count = progress.steps.filter(step => step.done).length;
  return (
    <section className="canvas-agent-progress" aria-label="任务进度">
      <header>
        <strong title={progress.title}>任务：{progress.title}</strong>
        <span role="status" data-state={status}>
          · {{ running: '进行中', pending: '待执行', completed: '已完成', cancelled: '已取消' }[status]} {count}/{progress.steps.length}
        </span>
      </header>
      <ol>
        {progress.steps.map(step => (
          <li key={step.id} className={step.done ? 'is-done' : ''}>
            <span role="img" aria-label={step.done ? '已完成' : '未完成'}>
              {step.done && <Check size={13} strokeWidth={2.5} aria-hidden="true" />}
            </span>
            <div><b>{step.label}</b>：{step.action}</div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function allNodesAlreadyRunForApproval(
  nodes: readonly CanvasNodeSnapshot[],
  nodeIds: readonly string[],
): boolean {
  if (!nodeIds.length) return false;
  return nodeIds.every((nodeId) => nodeAlreadyRunForApproval(nodes.find((node) => String(node.id || '') === nodeId)));
}

function approvalTargetIds(
  card: AskCard,
  proposal: ActionProposal | undefined,
  resolve: (id: string) => string,
): string[] {
  const cardIds = (card.node_keys || []).map((id) => resolve(String(id || '')));
  const actionIds = (proposal?.actions || []).flatMap((action) => (
    action.type === 'execute_node_skill' ? [resolve(String(action.nodeId || ''))] : []
  ));
  return [...new Set([...cardIds, ...actionIds].filter(Boolean))];
}

function runBatchSignature(ids: string[], idMap: Record<string, string>) {
  return JSON.stringify([...new Set(ids.map(id => idMap[id] || id))].sort());
}

function hideRunProposal(proposal: ActionProposal, approvals: AskCard[], idMap: Record<string, string>) {
  if (!proposal.actions.length || !proposal.actions.every(action => action.type === 'execute_node_skill')) return false;
  if (proposal.status === 'applying') return true;
  if (proposal.status !== 'pending') return false;
  const signature = runBatchSignature(proposal.actions.map(action => action.nodeId), idMap);
  return approvals.some(card => runBatchSignature(card.node_keys || [], idMap) === signature);
}

function appliedStageOutcome(playbookId: string, current: ActionProposal) {
  const stage = current.status === 'applied'
    ? inferAppliedPlaybookStage(
      playbookId,
      current.actions,
      (id) => getCanvasSnapshot().nodes.find((node) => node.id === id)?.type || '',
    )
    : null;
  const landed = current.status === 'applied' || current.status === 'partial' || current.status === 'exec_failed';
  return {
    ...diskProposalOutcome(current),
    ...(stage != null && playbookId ? { playbookId, stage } : {}),
    ...(landed && current.effectedNodes?.length ? { effectedNodes: current.effectedNodes } : {}),
    ...(landed && current.changelog ? { changelog: current.changelog } : {}),
  };
}
type AgentMode = 'confirm' | 'auto';
type ChatTurn = AgentChatMessage & {
  playbookId?: string;
  createdMediaIds?: string[];
  askBinding?: {jobId:string; turnId:string};
  historySeq: number;
  versions?: DeliveredVersion[];
  awaitingReceipt?: boolean;
  turnDone?: boolean;
  elapsedMs?: number;
  contextRatio?: number;
  reaction?: 'up' | 'down';
};
type ComposerAttachment = { id: string; name: string; url: string; media: 'image' | 'video' };
/** 流式输出期间用户追加的待发送消息：流结束后按顺序自动发出。 */
type QueuedFollowupMessage = {
  id: string;
  text: string;
  attachments: ComposerAttachment[];
  playbookId: string;
  draftText?: string;
  retry?: BusyRetry;
  continueJobId?: string;
  retryBeforeSeq?: number;
};

function uid(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function formatContextTokens(value: number): string {
  const n = Math.max(0, Number(value) || 0);
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(Math.round(n));
}

function formatHistoryTime(value: number): string {
  const date = new Date(Number(value) || Date.now());
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

/** 消息头的时间：今天只给时分，更早给月/日。 */
function formatTurnTime(value: number): string {
  const date = new Date(Number(value) || Date.now());
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  if (sameDay) return `${hh}:${mm}`;
  return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')} ${hh}:${mm}`;
}

function stopEvent(event: SyntheticEvent): void {
  if ('button' in event && event.button === 1) return;
  event.stopPropagation();
}

const FLOATING_OBSTACLE_SELECTOR = [
  '.image-gen-dock-host',
  '.image-action-bar-host',
  '.selection-action-bar-host',
  '.frame-group-action-bar-host',
  '.image-batch-action-bar-host',
  '.text-format-bar-host',
  '.text-node-dock-host',
  '.video-trim-dock.active',
  '.canvas-pin-hub',
  '.minimap:not(.is-hidden)',
].join(',');

function resolveFloatingPlacement(
  root: HTMLElement,
  panel: HTMLElement,
  desired: { x: number; y: number },
  width: number,
  height: number,
): { x: number; y: number; height: number } {
  const rootRect = root.getBoundingClientRect();
  const gap = 12;
  const minTop = 72;
  const minHeight = Math.min(320, Math.max(220, root.clientHeight - minTop - gap));
  const obstacles = [...root.querySelectorAll<HTMLElement>(FLOATING_OBSTACLE_SELECTOR)]
    .filter((element) => element !== panel && !panel.contains(element))
    .map((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        Number(style.opacity) === 0 ||
        rect.width < 2 ||
        rect.height < 2
      ) return null;
      return {
        left: rect.left - rootRect.left,
        top: rect.top - rootRect.top,
        right: rect.right - rootRect.left,
        bottom: rect.bottom - rootRect.top,
      };
    })
    .filter((rect): rect is NonNullable<typeof rect> => Boolean(rect));
  const heights = new Set<number>([height]);
  obstacles.forEach((rect) => {
    heights.add(Math.min(height, rect.top - minTop - gap));
    heights.add(Math.min(height, root.clientHeight - rect.bottom - gap * 2));
  });
  const candidates: Array<{ x: number; y: number; height: number; score: number }> = [];
  for (const candidateHeight of [...heights].filter((value) => value >= minHeight)) {
    const maxX = Math.max(gap, root.clientWidth - width - gap);
    const maxY = Math.max(minTop, root.clientHeight - candidateHeight - gap);
    const xs = new Set<number>([desired.x, gap, maxX]);
    const ys = new Set<number>([desired.y, minTop, maxY]);
    obstacles.forEach((rect) => {
      xs.add(rect.left - width - gap);
      xs.add(rect.right + gap);
      ys.add(rect.top - candidateHeight - gap);
      ys.add(rect.bottom + gap);
    });
    for (const rawX of xs) {
      for (const rawY of ys) {
        const x = Math.min(maxX, Math.max(gap, rawX));
        const y = Math.min(maxY, Math.max(minTop, rawY));
        const right = x + width;
        const bottom = y + candidateHeight;
        const collides = obstacles.some(
          (rect) =>
            x < rect.right + gap &&
            right > rect.left - gap &&
            y < rect.bottom + gap &&
            bottom > rect.top - gap,
        );
        if (collides) continue;
        candidates.push({
          x,
          y,
          height: candidateHeight,
          score:
            Math.hypot(x - desired.x, y - desired.y) +
            Math.max(0, height - candidateHeight) * 1.5,
        });
      }
    }
  }
  return candidates.sort((a, b) => a.score - b.score)[0] || {
    x: Math.max(gap, desired.x),
    y: Math.max(minTop, desired.y),
    height,
  };
}

type MentionInsert = Pick<MentionCandidate, 'kind' | 'id'> & MentionLook;

function composerPlainText(root: HTMLElement): string {
  let out = '';
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent || '';
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    const kind = node.dataset.mentionKind;
    const id = node.dataset.mentionId;
    if ((kind === 'node' || kind === 'model') && id) {
      if (out.endsWith('}}')) out += ' ';
      out += mentionChipToken({ kind, id });
      return;
    }
    if (node.dataset.skillChip || node.dataset.dropAnchor) return;
    if (node.tagName === 'BR') {
      out += '\n';
      return;
    }
    node.childNodes.forEach(walk);
  };
  root.childNodes.forEach(walk);
  return out.replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').trim();
}

type VideoFrameContext = { nodeId: string; timecode: string; sourceFrame: number; fps: number };
type FrameBinding = {
  epoch: number;
  original: HTMLElement;
  annotation: HTMLElement;
  context: VideoFrameContext;
};

// 绑定真实胶囊。删掉后重新 @ 同名节点或粘贴同样的文本，均不能恢复旧上下文。
function activeFrameBindings(root: HTMLElement | null, bindings: FrameBinding[], epoch: number) {
  return bindings.filter(item => item.epoch === epoch
    && root?.contains(item.original) && root.contains(item.annotation));
}

function withFrameContexts(text: string, bindings: FrameBinding[]) {
  const blocks = new Set<string>();
  for (const { context } of bindings) {
    const { nodeId, timecode, sourceFrame, fps } = context;
    blocks.add('[SourceContext]\n' + JSON.stringify({ nodeId, timecode, sourceFrame, fps }));
  }
  return [text, ...blocks].join('\n\n');
}

function caretQuery(root: HTMLElement): string | null {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !root.contains(sel.anchorNode)) return null;
  if (sel.anchorNode?.nodeType !== Node.TEXT_NODE) return null;
  return mentionQueryAt(sel.anchorNode.textContent || '', sel.anchorOffset);
}

function closeMentionPreviews() {
  document.querySelectorAll('.canvas-agent-mention-preview').forEach((node) => node.remove());
}

function ensureSkillChip(root: HTMLElement, title: string | null) {
  const existing = root.querySelector(':scope > [data-skill-chip]');
  if (!title) {
    existing?.remove();
    return;
  }
  if (existing instanceof HTMLElement) {
    const label = existing.querySelector('[data-skill-label]') || existing.querySelector('span:last-child');
    if (label) label.textContent = title;
    if (existing !== root.firstChild) root.prepend(existing);
    return;
  }
  const chip = document.createElement('span');
  chip.className = 'canvas-agent-skill-chip';
  chip.contentEditable = 'false';
  chip.dataset.skillChip = '1';
  const icon = document.createElement('span');
  icon.className = 'canvas-agent-skill-chip-icon';
  icon.textContent = '✦';
  const label = document.createElement('span');
  label.dataset.skillLabel = '1';
  label.textContent = title;
  chip.append(icon, label);
  root.prepend(chip);
}

function replaceComposerText(root: HTMLElement, text: string) {
  const chip = root.querySelector(':scope > [data-skill-chip]');
  root.replaceChildren();
  if (text) root.append(document.createTextNode(text));
  if (chip) root.prepend(chip);
}

function keepCaretAfterSkill(root: HTMLElement) {
  const chip = root.querySelector(':scope > [data-skill-chip]');
  const sel = window.getSelection();
  if (!chip || !sel || !sel.isCollapsed || !sel.rangeCount || !root.contains(sel.anchorNode)) return;
  const range = sel.getRangeAt(0);
  const before = document.createRange();
  before.setStart(root, 0);
  before.setEnd(range.startContainer, range.startOffset);
  if (!before.intersectsNode(chip)) placeCaretAfter(chip);
}

function placeCaretAfter(node: Node) {
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.setStartAfter(node);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
}

function mentionPill(item: MentionInsert): HTMLSpanElement {
  const pill = document.createElement('span');
  pill.className = 'canvas-agent-skill-chip canvas-agent-mention-pill';
  pill.contentEditable = 'false';
  pill.dataset.mentionKind = item.kind;
  pill.dataset.mentionId = item.id;
  if (item.isGroup) pill.dataset.mentionGroup = 'true';
  if (item.media === 'image' && (item.thumb || item.preview)) {
    const thumb = document.createElement('img');
    thumb.className = 'canvas-agent-mention-pill-thumb';
    thumb.alt = '';
    thumb.src = item.thumb || item.preview || '';
    if (item.thumb && item.preview && item.thumb !== item.preview) {
      thumb.addEventListener('error', () => {
        if (thumb.dataset.fallback) return;
        thumb.dataset.fallback = '1';
        thumb.src = item.preview || '';
      });
    }
    pill.append(thumb);
  }
  const label = document.createElement('span');
  label.className = 'canvas-agent-mention-pill-label';
  const source = item.kind === 'node' && !item.label
    ? getCanvasSnapshot().nodes.find((node) => node.id === item.id)
    : undefined;
  const sourceRecord = source as { title?: unknown; name?: unknown } | undefined;
  const shown = String(
    item.label
    || sourceRecord?.title
    || sourceRecord?.name
    || item.id,
  ).trim();
  label.textContent = shown;
  pill.append(label);
  const preview = document.createElement('span');
  preview.className = 'canvas-agent-mention-preview';
  if (item.media === 'video' && item.preview) {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.src = item.preview;
    preview.append(video);
  } else if (item.preview || item.thumb) {
    const img = document.createElement('img');
    img.alt = '';
    img.src = item.thumb || item.preview || '';
    if (item.thumb && item.preview && item.thumb !== item.preview) {
      img.addEventListener('error', () => {
        if (img.dataset.fallback) return;
        img.dataset.fallback = '1';
        img.src = item.preview || '';
      });
    }
    preview.append(img);
  }
  const caption = document.createElement('span');
  caption.textContent = shown;
  preview.append(caption);
  pill.append(preview);
  const closePreview = () => {
    preview.classList.remove('is-open');
    if (preview.parentElement !== pill) pill.append(preview);
  };
  pill.addEventListener('mouseenter', () => {
    document.body.append(preview);
    preview.classList.add('is-open');
    const rect = pill.getBoundingClientRect();
    const width = 168;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const height = preview.offsetHeight;
    let top = rect.top - height - 8;
    if (top < 8) top = Math.min(window.innerHeight - height - 8, rect.bottom + 8);
    preview.style.left = `${left}px`;
    preview.style.top = `${top}px`;
  });
  pill.addEventListener('mouseleave', closePreview);
  return pill;
}

function sanitizeRangeInComposer(root: HTMLElement, range: Range, clientX?: number): Range {
  const safe = document.createRange();
  if (!root.contains(range.startContainer)) {
    safe.selectNodeContents(root);
    safe.collapse(false);
    return safe;
  }
  const startEl = range.startContainer instanceof HTMLElement
    ? range.startContainer
    : range.startContainer.parentElement;
  const locked = startEl?.closest('.canvas-agent-mention-pill, [data-skill-chip], [data-drop-anchor]');
  if (locked && root.contains(locked)) {
    if (locked.hasAttribute('data-skill-chip')) {
      safe.setStartAfter(locked);
    } else if (typeof clientX === 'number') {
      const rect = locked.getBoundingClientRect();
      if (clientX < rect.left + rect.width / 2) safe.setStartBefore(locked);
      else safe.setStartAfter(locked);
    } else {
      safe.setStartAfter(locked);
    }
  } else {
    safe.setStart(range.startContainer, range.startOffset);
  }
  const skillChip = root.querySelector(':scope > [data-skill-chip]');
  if (skillChip && safe.startContainer === root && safe.startOffset === 0) {
    safe.setStartAfter(skillChip);
  }
  safe.collapse(true);
  return safe;
}

function resolveDropRangeInComposer(root: HTMLElement, clientX: number, clientY: number): Range | null {
  const box = root.getBoundingClientRect();
  if (clientX < box.left || clientX > box.right || clientY < box.top || clientY > box.bottom) {
    return null;
  }
  const hitEl = document.elementFromPoint(clientX, clientY);
  const locked = hitEl instanceof HTMLElement
    ? hitEl.closest('.canvas-agent-mention-pill, [data-skill-chip], [data-drop-anchor]')
    : null;
  if (locked && root.contains(locked)) {
    const range = document.createRange();
    if (locked.hasAttribute('data-skill-chip')) {
      range.setStartAfter(locked);
    } else {
      const rect = locked.getBoundingClientRect();
      if (clientX < rect.left + rect.width / 2) range.setStartBefore(locked);
      else range.setStartAfter(locked);
    }
    return sanitizeRangeInComposer(root, range, clientX);
  }
  let rawRange: Range | null = null;
  const docAny = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  if (typeof docAny.caretRangeFromPoint === 'function') {
    rawRange = docAny.caretRangeFromPoint(clientX, clientY);
  } else if (typeof docAny.caretPositionFromPoint === 'function') {
    const pos = docAny.caretPositionFromPoint(clientX, clientY);
    if (pos?.offsetNode) {
      rawRange = document.createRange();
      rawRange.setStart(pos.offsetNode, pos.offset);
      rawRange.collapse(true);
    }
  }
  if (rawRange && root.contains(rawRange.startContainer)) {
    return sanitizeRangeInComposer(root, rawRange, clientX);
  }
  const fallback = document.createRange();
  fallback.selectNodeContents(root);
  fallback.collapse(false);
  return sanitizeRangeInComposer(root, fallback, clientX);
}

function measureDropCaret(
  root: HTMLElement,
  fieldEl: HTMLElement,
  range: Range,
): { x: number; y: number; height: number } | null {
  const fieldRect = fieldEl.getBoundingClientRect();
  const rootRect = root.getBoundingClientRect();
  const clampResult = (left: number, top: number, rawHeight: number) => ({
    x: Math.max(0, Math.min(Math.max(0, fieldRect.width - 2), left - fieldRect.left)),
    y: Math.max(0, top - fieldRect.top),
    height: Math.max(16, Math.min(24, rawHeight || 20)),
  });
  const rects = [...range.getClientRects()].filter((r) => r.height > 0);
  if (rects.length) {
    const first = rects[0];
    return clampResult(first.left, first.top, first.height);
  }
  const { startContainer, startOffset } = range;
  if (startContainer.nodeType === Node.TEXT_NODE) {
    const textNode = startContainer as Text;
    const len = textNode.length;
    if (len > 0) {
      const probe = document.createRange();
      if (startOffset > 0) {
        probe.setStart(textNode, startOffset - 1);
        probe.setEnd(textNode, startOffset);
        const r = probe.getBoundingClientRect();
        if (r.height > 0) return clampResult(r.right, r.top, r.height);
      }
      if (startOffset < len) {
        probe.setStart(textNode, startOffset);
        probe.setEnd(textNode, startOffset + 1);
        const r = probe.getBoundingClientRect();
        if (r.height > 0) return clampResult(r.left, r.top, r.height);
      }
    }
  } else if (startContainer === root) {
    const children = [...root.childNodes];
    const prevEl = children.slice(0, startOffset).reverse().find((n): n is HTMLElement => n instanceof HTMLElement);
    if (prevEl) {
      const r = prevEl.getBoundingClientRect();
      if (r.height > 0) return clampResult(r.right + 1, r.top, r.height);
    }
    const nextEl = children.slice(startOffset).find((n): n is HTMLElement => n instanceof HTMLElement);
    if (nextEl) {
      const r = nextEl.getBoundingClientRect();
      if (r.height > 0) return clampResult(r.left - 1, r.top, r.height);
    }
  }
  return clampResult(rootRect.left + 1, rootRect.top + 3, 20);
}

function insertDropAnchor(root: HTMLElement, preferredRange?: Range | null): HTMLSpanElement {
  const anchor = document.createElement('span');
  anchor.className = 'canvas-agent-drop-anchor';
  anchor.contentEditable = 'false';
  anchor.dataset.dropAnchor = '1';
  anchor.textContent = '上传中…';
  let targetRange: Range | null = null;
  if (preferredRange && root.contains(preferredRange.startContainer)) {
    targetRange = sanitizeRangeInComposer(root, preferredRange);
  } else {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && root.contains(sel.anchorNode)) {
      targetRange = sanitizeRangeInComposer(root, sel.getRangeAt(0));
    }
  }
  if (!targetRange) {
    targetRange = document.createRange();
    targetRange.selectNodeContents(root);
    targetRange.collapse(false);
    targetRange = sanitizeRangeInComposer(root, targetRange);
  }
  targetRange.insertNode(anchor);
  return anchor;
}

function replaceAnchorWithMentions(
  root: HTMLElement,
  anchor: HTMLSpanElement | null,
  items: MentionInsert[],
): void {
  if (!items.length) {
    if (anchor && anchor.parentNode) anchor.remove();
    return;
  }
  const fragment = document.createDocumentFragment();
  let insertedAny = false;
  for (const item of items) {
    const existing = root.querySelector(
      `[data-mention-kind="${item.kind}"][data-mention-id="${CSS.escape(item.id)}"]`,
    );
    if (existing) continue;
    fragment.append(mentionPill(item));
    insertedAny = true;
  }
  if (!insertedAny) {
    if (anchor && anchor.parentNode) anchor.remove();
    return;
  }
  const trailingSpace = document.createTextNode(' ');
  fragment.append(trailingSpace);
  if (anchor && anchor.parentNode && root.contains(anchor)) {
    anchor.replaceWith(fragment);
  } else {
    root.append(fragment);
  }
  root.focus();
  placeCaretAfter(trailingSpace);
}

function insertMentionPill(root: HTMLElement, item: MentionInsert) {
  const sel = window.getSelection();
  let anchor: Text | null = null;
  if (sel && sel.rangeCount && sel.anchorNode?.nodeType === Node.TEXT_NODE && root.contains(sel.anchorNode)) {
    const textNode = sel.anchorNode as Text;
    const cursor = sel.anchorOffset;
    const raw = textNode.textContent || '';
    const before = raw.slice(0, cursor).replace(/@([^\s@{}]*)$/, '');
    const after = raw.slice(cursor);
    textNode.textContent = before;
    anchor = textNode;
    if (after) textNode.after(document.createTextNode(after));
  }
  const existing = root.querySelector(
    `[data-mention-kind="${item.kind}"][data-mention-id="${CSS.escape(item.id)}"]`,
  );
  if (existing) {
    const next = existing.nextSibling;
    placeCaretAfter(next?.nodeType === Node.TEXT_NODE ? next : existing);
    return;
  }
  const pill = mentionPill(item);
  const space = document.createTextNode(' ');
  if (anchor?.parentNode) {
    anchor.after(pill);
    pill.after(space);
  } else {
    root.append(pill, space);
  }
  placeCaretAfter(space);
}

function useCanvasEditorVisible(active: boolean): boolean {
  const editorVisible = useCanvasBridgeStore((s) => s.editorVisible);
  useEffect(() => {
    syncCanvasBridge({
      editorVisible: isInfiniteCanvasEditorOpen(),
      canvasId: getCanvasSnapshot().canvasId || '',
    });
  }, [active]);
  return active && editorVisible;
}

function isExternalFileDrag(dt: DataTransfer | null): boolean {
  if (!dt) return false;
  const types = [...(dt.types || [])];
  if (types.includes('application/x-canvas-agent-image')) return false;
  if (types.includes('Files') || types.includes('application/x-moz-file')) return true;
  return [...(dt.items || [])].some((item) => item?.kind === 'file');
}

function beginAgentImageDrag(event: ReactDragEvent<HTMLImageElement>, url: string, title: string) {
  const imageUrl = String(url || '').trim();
  if (!imageUrl) {
    event.preventDefault();
    return;
  }
  event.dataTransfer.setData('application/x-canvas-agent-image', JSON.stringify({
    url: imageUrl,
    title: String(title || '').trim(),
  }));
  event.dataTransfer.effectAllowed = 'copy';
}

function revokeAttachmentUrls(items: ReadonlyArray<{ url: string }>): void {
  for (const item of items) {
    if (typeof item.url === 'string' && item.url.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(item.url);
      } catch {
        /* ignore */
      }
    }
  }
}

async function homeAttachmentToFile(att: ComposerAttachment): Promise<File | null> {
  const url = String(att.url || '').trim();
  if (!url) return null;
  const mimeExt = (mime: string) => {
    const sub = (mime.split('/')[1] || 'png').split('+')[0].toLowerCase();
    return sub === 'jpeg' ? 'jpg' : sub || 'png';
  };
  const filenameWithExt = (rawName: string, mime: string) => {
    const base = String(rawName || '').trim() || `reference-${Date.now()}`;
    return /\.[a-z0-9]{2,5}$/i.test(base) ? base : `${base}.${mimeExt(mime)}`;
  };
  try {
    if (/^data:/i.test(url)) {
      const matched = /^data:([^;,]+)?(?:;(base64))?,(.*)$/i.exec(url);
      if (!matched) return null;
      const mime = (matched[1] || 'image/png').trim();
      const isBase64 = Boolean(matched[2]);
      const payload = matched[3] || '';
      let buffer: ArrayBuffer;
      if (isBase64) {
        const binary = atob(payload);
        buffer = new ArrayBuffer(binary.length);
        const bytes = new Uint8Array(buffer);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      } else {
        const encoded = new TextEncoder().encode(decodeURIComponent(payload));
        buffer = encoded.slice().buffer;
      }
      return new File([buffer], filenameWithExt(att.name, mime), { type: mime });
    }
    if (/^blob:/i.test(url)) {
      const response = await fetch(url);
      if (!response.ok) return null;
      const blob = await response.blob();
      const mime = blob.type || 'image/png';
      return new File([blob], filenameWithExt(att.name, mime), { type: mime });
    }
    return null;
  } catch {
    return null;
  }
}

function UserMessageBody({
  content,
  skillLabel,
  onLocateNode,
  snapshot,
}: {
  content: string;
  skillLabel?: string;
  onLocateNode?: (nodeId: string) => void;
  snapshot?: ReturnType<typeof getCanvasSnapshot>;
}) {
  const snap = snapshot ?? getCanvasSnapshot();
  const nodes = new Map(snap.nodes.map((node) => [node.id, node]));
  const models = new Map(
    mentionModelCandidates(snap.availableModels).map((item) => [item.id, item.label]),
  );
  const pieces = historyPieces(content);
  let nodeOrder = 0;
  const refLabel = (node: ReturnType<typeof getCanvasSnapshot>['nodes'][number] | undefined, id: string, index: number) => {
    if (!node) return id;
    const attr = node as unknown as { title?: unknown; name?: unknown };
    const named = String(attr.title || attr.name || '').trim();
    if (named) return named;
    if (node.type === 'image') return `参考图 ${index + 1}`;
    if (node.type === 'video') return `视频 ${index + 1}`;
    return `节点 ${index + 1}`;
  };
  return (
    <span className="canvas-agent-user-body">
      <span className="canvas-agent-user-text">
        {skillLabel ? (
          <span className="canvas-agent-user-skill-chip">
            <Sparkles aria-hidden="true" />
            {skillLabel}
          </span>
        ) : null}
        {pieces.map((piece, index) => {
          if (piece.type === 'text') {
            return <span key={index}>{piece.text}</span>;
          }
          if (piece.type === 'model') {
            return (
              <span key={index} className="canvas-agent-skill-chip canvas-agent-mention-pill">
                <span className="canvas-agent-mention-pill-label">
                  {models.get(piece.id) || piece.id}
                </span>
              </span>
            );
          }
          const currentOrder = nodeOrder;
          nodeOrder += 1;
          const node = nodes.get(piece.id);
          const named = node ? mentionLook(node) : null;
          const label = named?.isGroup ? named.label : refLabel(node, piece.id, currentOrder);
          const src = named?.media === 'image' ? (named.thumb || named.preview || '') : '';
          const previewUrl = named?.preview || src;
          return (
            <button
              type="button"
              className="canvas-agent-user-inline-pill"
              data-mention-group={named?.isGroup}
              key={`${piece.id}-${index}`}
              title={label}
              onClick={(event) => {
                event.stopPropagation();
                onLocateNode?.(piece.id);
              }}
            >
              {src ? (
                <img
                  className="canvas-agent-user-inline-pill-thumb"
                  src={src}
                  alt=""
                  draggable
                  onError={(event) => {
                    const img = event.currentTarget;
                    if (img.dataset.fallback || !previewUrl || previewUrl === src) return;
                    img.dataset.fallback = '1';
                    img.src = previewUrl;
                  }}
                  onDragStart={(event) => beginAgentImageDrag(event, previewUrl, label)}
                />
              ) : null}
              <span className="canvas-agent-user-inline-pill-label">{label}</span>
            </button>
          );
        })}
      </span>
    </span>
  );
}

function removeMentionBeforeCaret(root: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || !sel.isCollapsed || !sel.anchorNode || !root.contains(sel.anchorNode)) return false;
  const prev = sel.anchorNode.nodeType === Node.TEXT_NODE && sel.anchorOffset === 0
    ? sel.anchorNode.previousSibling
    : sel.anchorNode === root
      ? root.childNodes[sel.anchorOffset - 1] || null
      : null;
  if (!(prev instanceof HTMLElement) || !prev.classList.contains('canvas-agent-mention-pill')) return false;
  prev.remove();
  return true;
}

export function AgentFloatingPanel({
  rootRef,
  active,
}: {
  rootRef: MutableRefObject<HTMLDivElement | null>;
  active: boolean;
}) {
  const [portalRoot, setPortalRoot] = useState<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [expandedRect, setExpandedRect] = useState<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);
  const [floating, setFloating] = useState(false);
  const [floatingPosition, setFloatingPosition] = useState({ x: 24, y: 84 });
  const [floatingHeight, setFloatingHeight] = useState(560);
  const [width, setWidth] = useState(420);
  const [title, setTitle] = useState('探索创作方向');
  const [conversationId, setConversationId] = useState('');
  const [homeLaunchNonce, setHomeLaunchNonce] = useState(0);
  const [homeScriptMention, setHomeScriptMention] = useState<HomeAgentScriptMention | null>(null);
  const conversationIdRef = useRef('');
  const homeLaunchRef = useRef<HomeAgentLaunchPayload | null>(null);
  const citedNodesRef = useRef<string[]>([]);
  const effectedRef = useRef<Array<{ id: string; nodeType: string; label?: string }>>([]);
  const playbookIdRef = useRef('');
  const sessionPlaybookRef = useRef('');
  const hasActiveWorkflowRef = useRef(false);
  const appliedSkillRef = useRef('');
  const sessionEpochRef = useRef(0);
  const activeStreamIdRef = useRef(0);
  const checkedWakeupConversationRef = useRef('');
  const pendingFeedbackIdRef = useRef('');
  /** 服务端作业 id：这一轮 Agent 任务的账本，不随页面刷新消失。 */
  const jobIdRef = useRef('');
  const stopTargetRef = useRef<{conversationId:string; jobId:string; turnId:string} | null>(null);
  const proposalJobRef = useRef<Map<string, string>>(new Map());
  const continueCountRef = useRef<Map<string, number>>(new Map());
  /** 刷新后提案上带着 jobId；同一次会话里还有内存映射兜底。 */
  const jobIdOfProposal = useCallback((proposal: ActionProposal) => (
    proposal.jobId || proposalJobRef.current.get(proposal.id) || ''
  ), []);
  /** 刷新后仅从服务端核实过的签发基线恢复，提交时仍复核当前实时来源。 */
  const runScopeRef = useRef<Map<string, RunScope>>(new Map());
  const [savingEdit, setSavingEdit] = useState<{
    key: string; canvasId: string; epoch: number; expected: RunScope;
    request?: { answer: AskAnswer; selectedIds: string[] };
  }>();
  const lastIdMapRef = useRef<Record<string, string>>({});
  const askHistoryRef = useRef<ChatTurn[]>([]);
  const historySeqRef = useRef(0);
  const askedRef = useRef(new Set<string>());
  // 批准后正在生成的节点：全部出结果后自动发一条系统通知，让模型接着往下走。
  const autoWatchRef = useRef(new Set<string>());
  const manualWatchRef = useRef(new Map<string, string>()); // 手动提交的节点 → 原审批消息
  const autoWakeupRef = useRef(false);
  const wokenBatchSignaturesRef = useRef(new Set<string>());
  const pendingWakeupRef = useRef(new Set<string>());
  const hydratedConversationRef = useRef('');
  // 从提案层兜底：只要这轮建了可生成节点，就盯到它们出结果为止
  // （不依赖审批卡上的 id，避免临时 id/换版本时漏通知）。
  const anchorWatchRef = useRef(false);
  const anchorWatchStartedAt = useRef(0);
  const anchorWatchBaselineRef = useRef<Set<string>>(new Set());
  const [askAnswers, setAskAnswers] = useState<Record<string, AskAnswer>>({});
  const [collapsedApprovalId, setCollapsedApprovalId] = useState('');
  const [anchorHistory, setAnchorHistory] = useState<Array<{ role: string; from: string; to: string; at: number }>>([]);
  const [promptIndexes, setPromptIndexes] = useState<Record<string, PromptIndex>>({});
  const [conversations, setConversations] = useState<AgentConversation[]>([]);
  const activeCanvasId = useCanvasBridgeStore((s) => s.canvasId);
  const selectedNodeIds = useCanvasBridgeStore((s) => open ? s.selectedNodeIds : null);
  const [consumedSelection, setConsumedSelection] = useState<readonly string[] | null>(null);
  const [composerFocused, setComposerFocused] = useState(false);
  const tabFocusRef = useRef(false);
  const consumeSelection = useCallback(() => {
    setConsumedSelection(useCanvasBridgeStore.getState().selectedNodeIds);
  }, []);
  const canvasMutationRevision = useCanvasBridgeStore((s) => s.mutationRevision);
  const agentActivity = useCanvasBridgeStore((s) => s.agentActivity);
  const [activityExpired, setActivityExpired] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [input, setInput] = useState('');
  const [playbookId, setPlaybookId] = useState('');
  playbookIdRef.current = playbookId;
  const [messages, setMessages] = useState<ChatTurn[]>([]);
  const [artifactFiles, setArtifactFiles] = useState<Array<{
    path: string;
    name: string;
    label: string;
    updatedAt: number;
    size: number;
    content: string;
    version?: number;
    shared?: boolean;
    updatedByConversationId?: string;
  }>>([]);
  const [artifactsOpen, setArtifactsOpen] = useState(false);
  const [artifactPath, setArtifactPath] = useState('');
  const { hideDeprecated, deprecatedCount } = useSyncExternalStore(subscribeDeprecatedView, getDeprecatedView);
  const [contextUsage, setContextUsage] = useState<{
    usedTokens: number;
    contextLimit: number;
    cacheReadTokens: number;
    remainingPercent: number;
  } | null>(null);
  const [proposals, setProposals] = useState<ActionProposal[]>([]);
  const proposalsRef = useRef<ActionProposal[]>([]);
  const writeQueueRef = useRef<Set<string>>(new Set());
  const [proposalOpen, setProposalOpen] = useState<Record<string, boolean>>({});
  const replaceProposals = useCallback((next: ActionProposal[] | ((items: ActionProposal[]) => ActionProposal[])) => {
    const resolved = typeof next === 'function' ? next(proposalsRef.current) : next;
    proposalsRef.current = resolved;
    setProposals(resolved);
  }, []);
  /** 记下这张卡发出时指向的节点与内容。卡上是临时 id 时，落板后要再记一次。 */
  const rememberRunScope = useCallback((messageId: string, card: AskCard,
    snapshot: Pick<ReturnType<typeof getCanvasSnapshot>, 'nodes' | 'connections'> = getCanvasSnapshot()) => {
    const nodeIds = [...(card.node_keys || [])].filter(Boolean);
    if (!nodeIds.length) return;
    runScopeRef.current.set(`${messageId}:${card.id}`, {
      nodeIds,
      digest: runScopeDigest(snapshot.nodes, nodeIds, snapshot.connections),
    });
  }, []);
  const proposalRows = useMemo(() => {
    const sorted = sortProposalsForDisplay(proposals);
    const latestProposal = Math.max(0, ...proposals.map(p => p.createdAt));
    const lastSuccess = [...messages].reverse().find(m => m.role === 'assistant' && m.turnDone && !m.asks?.length
      && (m.content.trim() || m.versions?.length || m.toolLogs?.length)
      && !m.toolLogs?.some(log => log.state === 'failed' || log.state === 'running'));
    let tier12Index = 0;
    return sorted.map((proposal) => {
      const archived = (proposal.status === 'failed' || proposal.status === 'exec_failed')
        && (latestProposal > proposal.createdAt
          || (lastSuccess?.id !== proposal.messageId && (lastSuccess?.createdAt ?? 0) > proposal.createdAt));
      const index = !archived && proposalDisplayTier(proposal.status) < 2 ? tier12Index++ : -1;
      const openKey = archived ? 'history:' + proposal.id : proposal.id;
      const open = proposalOpen[openKey] ?? (!archived && proposalDefaultOpen(proposal.status, index));
      return { proposal, open, openKey, archived };
    });
  }, [proposalOpen, proposals, messages]);
  useEffect(() => {
    setProposalOpen({});
    setLocalRunCards({});
  }, [conversationId]);

  /**
   * 重新读作业状态。流结束后作业在服务端可能已经 done/ waiting，
   * 不刷新的话本地还留着 running，90 秒后就会误报「上一轮已经中断」。
   */
  const refreshActiveJob = useCallback(() => {
    if (!conversationId) {
      setActiveJob(null);
      return;
    }
    const epoch = sessionEpochRef.current;
    void listAgentJobs(conversationId, { activeOnly: true }).then((jobs) => {
      if (sessionEpochRef.current === epoch && conversationId === conversationIdRef.current) {
        setActiveJob(jobs.find(job => job.canvas_id === activeCanvasId) || null);
      }
    }).catch(() => { /* 临时断网不视作执行结束，续跑前仍需重新核实 */ });
  }, [conversationId, activeCanvasId]);

  // 关页、断网、切标签页之后，靠作业账本把「刚才那轮」找回来。
  useEffect(() => {
    if (!open || !conversationId) {
      setActiveJob(null);
      return;
    }
    setJobNoticeHidden(false);
    refreshActiveJob();
  }, [open, conversationId, messages.length, refreshActiveJob]);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<AgentMode>('auto');
  const [menu, setMenu] = useState<
    'plus' | 'mode' | 'more' | 'history' | 'skills' | 'apps' | 'models' | 'skillPicker' | 'approval' | 'materials' | ''
  >('');
  const [showAppsHint, setShowAppsHint] = useState(true);
  const [historySearch, setHistorySearch] = useState('');
  const [renamingHistoryId, setRenamingHistoryId] = useState('');
  const [renamingHistoryDraft, setRenamingHistoryDraft] = useState('');
  const renamingHistoryCommitRef = useRef(false);
  const titleSyncRef = useRef({ editing: false, saving: 0, revision: 0 });
  useLayoutEffect(() => {
    titleSyncRef.current.editing = renaming || renamingHistoryId === conversationId && !!conversationId;
  }, [renaming, renamingHistoryId, conversationId]);
  const [notice, setNotice] = useState('');
  /** 打开面板时找回「这轮还没结束」的作业。 */
  const [activeJob, setActiveJob] = useState<AgentJobView | null>(null);
  const [progressCards, setProgressCards] = useState<ProgressCard[]>([]);
  const taskProgress = progressCards.at(-1)?.progress;
  const [jobNoticeHidden, setJobNoticeHidden] = useState(false);
  const [rollbackConfirmId, setRollbackConfirmId] = useState('');
  const [impactChoice, setImpactChoice] = useState<ImpactChoice[] | null>(null);
  /** 本地提案（重做）自己出的审批卡。服务端不会为它发卡，卡只活在这一屏。 */
  const [localRunCards, setLocalRunCards] = useState<Record<string, AskCard>>({});
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pendingCancelMarkerRef = useRef(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const dockStackRef = useRef<HTMLDivElement | null>(null);
  const previousBatchRef = useRef<DockBatch | null>(null);
  const incomingBatchRef = useRef('');
  const dockHeightRef = useRef(0);
  const followFrameRef = useRef(0);
  const autoFollowRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const isComposingRef = useRef(false);
  const shiftEnterRef = useRef(false);
  const [showScrollDown, setShowScrollDown] = useState(false);
  const [preferredModel, setPreferredModel] = useState('');
  const [agentModel, setAgentModel] = useState<AgentModelId>(readStoredAgentModel);
  const [approvalMode, setApprovalMode] = useState<'manual' | 'auto'>('manual');
  const [modelTab, setModelTab] = useState<'image' | 'video'>('image');
  const [skillSearch, setSkillSearch] = useState('');
  const [skillTab, setSkillTab] = useState<'all' | 'mine'>('all');
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([]);
  const [queuedMessages, setQueuedMessages] = useState<QueuedFollowupMessage[]>([]);
  const [queueOpen, setQueueOpen] = useState(true);
  const [prioritySendNonce, setPrioritySendNonce] = useState(0);
  const queuedMessagesRef = useRef<QueuedFollowupMessage[]>([]);
  const pendingPrioritySendRef = useRef<QueuedFollowupMessage | null>(null);
  const sendingQueueIdRef = useRef('');
  const stoppingRef = useRef<Promise<void> | null>(null);
  const wakeRetryAtRef = useRef(0);
  const manualStopRef = useRef(false);
  const streamingRef = useRef(false);
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);
  const scriptInputRef = useRef<HTMLInputElement | null>(null);
  const [scriptUploading, setScriptUploading] = useState(false);
  const [mediaUploading, setMediaUploading] = useState(false);
  const [fileDragOver, setFileDragOver] = useState(false);
  const [dropCaret, setDropCaret] = useState<{ x: number; y: number; height: number } | null>(null);
  const dragDepthRef = useRef(0);
  const dropRangeRef = useRef<Range | null>(null);
  const [pendingAttach, setPendingAttach] = useState<{
    ids: string[]; epoch: number; context?: VideoFrameContext; quickPrompt?: string;
  } | null>(null);
  const [frameBindings, setFrameBindings] = useState<FrameBinding[]>([]);
  const [pendingGuide, setPendingGuide] = useState<{ skillId: string; prompt: string } | null>(null);
  const [pendingScriptPicker, setPendingScriptPicker] = useState(false);
  const fieldRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const startedAt = useRef(0);
  const modeRef = useRef(mode);
  const approvalModeRef = useRef(approvalMode);
  const messagesRef = useRef<ChatTurn[]>([]);
  const askAnswersRef = useRef<Record<string, AskAnswer>>({});
  const attachmentsRef = useRef<ComposerAttachment[]>([]);
  const loadedCanvasIdRef = useRef('');
  const visible = useCanvasEditorVisible(active);
  useEffect(() => {
    if (!open || !visible || streaming || activeJob?.status !== 'executing') return;
    const timer = window.setInterval(refreshActiveJob, 10_000);
    return () => window.clearInterval(timer);
  }, [open, visible, streaming, activeJob?.status, refreshActiveJob]);
  modeRef.current = mode;
  approvalModeRef.current = approvalMode;
  messagesRef.current = messages;
  askAnswersRef.current = askAnswers;
  attachmentsRef.current = attachments;
  const replaceQueue = useCallback((items: QueuedFollowupMessage[]) => {
    queuedMessagesRef.current = items;
    setQueuedMessages(items);
  }, []);
  const scheduledSend = useCallback(() => nextPanelSend({
    streaming: streamingRef.current, stopping: !!stoppingRef.current, manualStop: manualStopRef.current,
    priority: !!pendingPrioritySendRef.current, queued: queuedMessagesRef.current.length,
  }), []);
  const resumeFollowups = useCallback(() => {
    if (!manualStopRef.current) return;
    manualStopRef.current = false;
    setPrioritySendNonce(n => n + 1);
  }, []);

  /** 清空待发送队列并释放其中的 blob: 附件，避免跨会话串台与内存泄漏。 */
  const clearQueuedMessages = useCallback(() => {
    queuedMessagesRef.current.forEach((item) => {
      if (item.attachments.length) revokeAttachmentUrls(item.attachments);
    });
    pendingPrioritySendRef.current = null;
    stoppingRef.current = null;
    sendingQueueIdRef.current = '';
    pendingCancelMarkerRef.current = false;
    wakeRetryAtRef.current = 0;
    manualStopRef.current = false;
    replaceQueue([]);
  }, [replaceQueue]);

  useLayoutEffect(() => {
    if (!active) {
      setPortalRoot(null);
      setOpen(false);
      clearPendingHomeAgentLaunch();
      return;
    }
    // 根节点可能晚于这一帧才挂上。只排一次 rAF 会在 current 仍为空时停住，浮窗再也出不来。
    let frame = 0;
    const sync = () => {
      const node = rootRef.current;
      if (node) {
        setPortalRoot(node);
        return;
      }
      frame = requestAnimationFrame(sync);
    };
    sync();
    return () => cancelAnimationFrame(frame);
  }, [active, rootRef]);

  useEffect(() => {
    if (!menu) return;
    const closeOnOutside = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      const trigger = target?.closest<HTMLElement>('[data-agent-menu-trigger]')?.dataset.agentMenuTrigger;
      if (
        target?.closest('.canvas-agent-menu') ||
        target?.closest('.canvas-agent-composer-bar') ||
        (trigger && trigger === menu)
      ) return;
      setMenu('');
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenu('');
    };
    document.addEventListener('pointerdown', closeOnOutside, true);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside, true);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [menu]);

  const scheduleFollow = useCallback(() => {
    if (followFrameRef.current || !autoFollowRef.current) return;
    followFrameRef.current = requestAnimationFrame(() => {
      followFrameRef.current = 0;
      const body = bodyRef.current;
      if (body && autoFollowRef.current) body.scrollTop = body.scrollHeight;
    });
  }, []);

  useLayoutEffect(scheduleFollow, [scheduleFollow, messages, proposals, progressCards, error, impactChoice, streaming]);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    const stack = dockStackRef.current;
    if (!open || !visible || !body || !stack) return;
    // 底栏占用的高度随过渡逐帧改变。消息更新和尺寸变化共用一次帧回调。
    const observer = new ResizeObserver(() => {
      dockHeightRef.current = stack.offsetHeight;
      scheduleFollow();
    });
    observer.observe(stack);
    observer.observe(body);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(followFrameRef.current);
      followFrameRef.current = 0;
      previousBatchRef.current = null;
    };
  }, [open, visible, portalRoot, scheduleFollow]);

  const handleMessageWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    const body = bodyRef.current;
    if (!body || !event.deltaY || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const dock = event.currentTarget !== body;
    // 底部卡片与消息列表是同级元素。内层可滚动时保留原生滚动，到边界再交给消息列表。
    if (dock) {
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      for (let el: Element | null = event.target as Element; el && el !== event.currentTarget; el = el.parentElement) {
        if (el.scrollHeight <= el.clientHeight || !/auto|scroll/.test(getComputedStyle(el).overflowY)) continue;
        if (event.deltaY < 0 ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1) return;
      }
    }
    if (event.deltaY < 0 && body.scrollTop > 0) {
      autoFollowRef.current = false;
      lastScrollTopRef.current = body.scrollTop;
    }
    if (dock) {
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? body.clientHeight : 1;
      body.scrollTop += event.deltaY * unit;
    }
  };

  useEffect(
    () => () => {
      activeStreamIdRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      revokeAttachmentUrls(attachmentsRef.current);
      queuedMessagesRef.current.forEach((item) => {
        if (item.attachments.length) revokeAttachmentUrls(item.attachments);
      });
      stoppingRef.current = null;
      pendingPrioritySendRef.current = null;
      queuedMessagesRef.current = [];
      closeMentionPreviews();
      clearPendingHomeAgentLaunch();
    },
    [],
  );

  useEffect(() => {
    const root = portalRoot;
    const isDockedRight = Boolean(active && open && !floating && !expanded);
    const reservedWidth = isDockedRight ? width : 0;
    const dockWidth =
      isDockedRight && (typeof window === 'undefined' || window.innerWidth > 720)
        ? width
        : 0;
    document.documentElement.style.setProperty('--canvas-agent-dock-width', `${dockWidth}px`);
    if (!root) {
      return () => {
        document.documentElement.style.removeProperty('--canvas-agent-dock-width');
      };
    }
    root.classList.toggle('canvas-agent-open', open && !floating);
    root.classList.toggle('canvas-agent-floating', open && floating);
    root.classList.toggle('canvas-agent-expanded', open && expanded && !floating);
    root.style.setProperty('--canvas-agent-reserved-width', `${reservedWidth}px`);
    return () => {
      root.classList.remove('canvas-agent-open', 'canvas-agent-floating', 'canvas-agent-expanded');
      root.style.removeProperty('--canvas-agent-reserved-width');
      document.documentElement.style.removeProperty('--canvas-agent-dock-width');
    };
  }, [active, expanded, floating, open, portalRoot, width]);

  useEffect(() => {
    if (menu === 'history') return;
    renamingHistoryCommitRef.current = false;
    setRenamingHistoryId('');
    setRenamingHistoryDraft('');
  }, [menu]);

  const exitExpanded = useCallback(() => {
    setMenu('');
    setExpanded(false);
    setExpandedRect(null);
  }, []);

  useEffect(() => {
    if (!open || !expanded || floating) {
      setExpandedRect(null);
    }
  }, [expanded, floating, open]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel || floating) return;
    if (!open || !expanded || !expandedRect) {
      panel.style.left = '';
      panel.style.top = '';
      panel.style.right = '';
      panel.style.bottom = '';
      panel.style.height = '';
      panel.style.marginInline = '';
      panel.style.transform = '';
      if (expanded && !expandedRect) {
        panel.style.width = '';
      }
    }
  }, [expanded, expandedRect, floating, open]);

  useEffect(() => {
    if (!open || !expanded || floating || !expandedRect) return;
    const clampToViewport = () => {
      if (window.matchMedia('(max-width: 720px)').matches) {
        setExpandedRect(null);
        return;
      }
      const root = portalRoot;
      if (!root) return;
      const maxWidth = Math.max(360, root.clientWidth - 24);
      const maxHeight = Math.max(320, root.clientHeight - 24);
      setExpandedRect((prev) => {
        if (!prev) return prev;
        const nextWidth = Math.min(maxWidth, Math.max(360, prev.width));
        const nextHeight = Math.min(maxHeight, Math.max(320, prev.height));
        const maxX = Math.max(12, root.clientWidth - nextWidth - 12);
        const maxY = Math.max(12, root.clientHeight - nextHeight - 12);
        const nextX = Math.min(maxX, Math.max(12, prev.x));
        const nextY = Math.min(maxY, Math.max(12, prev.y));
        if (
          nextWidth === prev.width &&
          nextHeight === prev.height &&
          nextX === prev.x &&
          nextY === prev.y
        ) {
          return prev;
        }
        return { x: nextX, y: nextY, width: nextWidth, height: nextHeight };
      });
    };
    clampToViewport();
    window.addEventListener('resize', clampToViewport);
    return () => window.removeEventListener('resize', clampToViewport);
  }, [expanded, expandedRect, floating, open, portalRoot]);

  useEffect(() => {
    if (!open || !expanded || floating) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('.dg-select-trigger[aria-expanded="true"]')) return;
      if (target?.closest?.('.canvas-agent-media-lightbox, .canvas-agent-history-rename-input, .canvas-agent-title-input')) return;
      event.preventDefault();
      event.stopPropagation();
      exitExpanded();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [exitExpanded, expanded, floating, open]);

  useEffect(() => {
    const sync = () => {
      if (document.documentElement.classList.contains('canvas-image-edit-open')) setOpen(false);
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const sync = () => {
      if (window.matchMedia('(max-width: 720px)').matches) setFloating(false);
    };
    sync();
    window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, []);

  useLayoutEffect(() => {
    if (!floating || !portalRoot || !panelRef.current) return;
    let frame = 0;
    const sync = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const panel = panelRef.current;
        if (!panel || panel.classList.contains('is-dragging')) return;
        const placement = resolveFloatingPlacement(
          portalRoot,
          panel,
          floatingPosition,
          panel.offsetWidth,
          floatingHeight,
        );
        if (
          placement.x !== floatingPosition.x ||
          placement.y !== floatingPosition.y ||
          placement.height !== floatingHeight
        ) {
          setFloatingPosition({ x: placement.x, y: placement.y });
          setFloatingHeight(placement.height);
        }
      });
    };
    const observer = new MutationObserver(sync);
    observer.observe(portalRoot, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'hidden'],
    });
    window.addEventListener('resize', sync);
    sync();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', sync);
    };
  }, [floating, floatingHeight, floatingPosition, portalRoot]);

  const clearConversationView = useCallback((options?: { clearList?: boolean }) => {
    sessionEpochRef.current += 1;
    consumeSelection();
    incomingBatchRef.current = '';
    previousBatchRef.current = { ask: '', approval: '' };
    setPendingAttach(null);
    setFrameBindings([]);
    activeStreamIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    conversationIdRef.current = '';
    hydratedConversationRef.current = '';
    checkedWakeupConversationRef.current = '';
    pendingFeedbackIdRef.current = '';
    jobIdRef.current = '';
    proposalJobRef.current.clear();
    citedNodesRef.current = [];
    effectedRef.current = [];
    sessionPlaybookRef.current = '';
    hasActiveWorkflowRef.current = false;
    askHistoryRef.current = [];
    askedRef.current = new Set();
    autoWatchRef.current.clear();
    manualWatchRef.current.clear();
    anchorWatchRef.current = false;
    anchorWatchBaselineRef.current.clear();
    autoWakeupRef.current = false;
    pendingWakeupRef.current.clear();
    wokenBatchSignaturesRef.current.clear();
    runScopeRef.current.clear();
    lastIdMapRef.current = {};
    revokeAttachmentUrls(attachmentsRef.current);
    clearQueuedMessages();
    setAttachments([]);
    setAskAnswers({});
    setConversationId('');
    setProgressCards([]);
    setContextUsage(null);
    setTitle('探索创作方向');
    setMessages([]);
    replaceProposals([]);
    if (options?.clearList) setConversations([]);
    setError('');
    setNotice('');
    setActiveJob(null);
    setJobNoticeHidden(false);
    setImpactChoice(null);
    setLocalRunCards({});
    setRollbackConfirmId('');
    streamingRef.current = false;
    setStreaming(false);
    setRenaming(false);
    setMenu('');
    // 新对话 = 新任务：技能芯片跟着清掉，避免上一轮的技能继续生效。
    appliedSkillRef.current = '';
    setPlaybookId('');
    if (composerRef.current) ensureSkillChip(composerRef.current, null);
  }, [clearQueuedMessages, consumeSelection, replaceProposals]);

  const showConversation = useCallback(async (id: string) => {
    const epoch = ++sessionEpochRef.current;
    consumeSelection();
    incomingBatchRef.current = '';
    setPendingAttach(null);
    setFrameBindings([]);
    const loadStream = ++activeStreamIdRef.current;
    abortRef.current?.abort();
    abortRef.current = null;
    streamingRef.current = false;
    setStreaming(false);
    clearQueuedMessages();
    hydratedConversationRef.current = '';
    checkedWakeupConversationRef.current = '';
    pendingFeedbackIdRef.current = '';
    autoWatchRef.current.clear();
    manualWatchRef.current.clear();
    anchorWatchRef.current = false;
    anchorWatchBaselineRef.current.clear();
    autoWakeupRef.current = false;
    hasActiveWorkflowRef.current = false;
    setImpactChoice(null);
    setLocalRunCards({});
    setRollbackConfirmId('');
    setActiveJob(null);
    if (id !== conversationIdRef.current) setProgressCards([]);
    const data = await loadAgentConversation(id);
    if (sessionEpochRef.current !== epoch || activeStreamIdRef.current !== loadStream) return;
    const live = getCanvasSnapshot();
    if (live.canvasId !== data.conversation.canvas_id) return;
    setProgressCards(restoreProgressCards(data.messages, data.taskProgress));
    runScopeRef.current.clear();
    lastIdMapRef.current = {};
    const liveNodes = live.nodes;
    conversationIdRef.current = data.conversation.id;
    citedNodesRef.current = Array.isArray(data.citedNodes) ? data.citedNodes : [];
    effectedRef.current = Array.isArray(data.effectedNodes) ? data.effectedNodes : [];
    hasActiveWorkflowRef.current = Boolean(data.hasActiveWorkflow);
    setAnchorHistory(Array.isArray(data.anchorHistory) ? data.anchorHistory : []);
    const restoredIndexes: Record<string, PromptIndex> = {};
    data.messages.forEach((message) => {
      const index = (message.metadata as { promptIndex?: PromptIndex } | undefined)?.promptIndex;
      if (index && Array.isArray(index.sections)) restoredIndexes[message.id] = index;
    });
    setPromptIndexes(restoredIndexes);
    setConversationId(data.conversation.id);
    setTitle(data.conversation.title);
    const restoredAnswers: Record<string, AskAnswer> = {};
    const restoredHistory: ChatTurn[] = [];
    const expiredProposalIds = new Set<string>();
    let verifiedProposalId = '';
    const askMessageIds = new Map<string, string>();
    historySeqRef.current = data.messages.length;
    data.messages.forEach((message, historySeq) => {
      if (message.role === 'assistant') {
        message.metadata?.asks?.forEach((card) => askMessageIds.set(card.id, message.id));
      }
      const batch = parseAskAnswers(message.metadata?.askAnswers);
      const answer = batch.length ? null : parseAskAnswer(message.metadata?.askAnswer);
      const answers = batch.length ? batch : answer ? [answer] : [];
      if (!answers.length) return;
      answers.forEach((item) => {
        const askMessageId = message.metadata?.answeredMessageId || askMessageIds.get(item.cardId);
        restoredAnswers[askMessageId ? `${askMessageId}:${item.cardId}` : item.cardId] = item;
      });
      restoredHistory.push({
        id: message.id,
        role: 'user',
        content: '',
        createdAt: message.created_at,
        historySeq,
        ...(batch.length ? { askAnswers: batch } : { askAnswer: answer || undefined }),
      });
    });
    const lastApprovalId = [...data.messages].reverse().find((m) =>
      m.metadata?.asks?.some((card) => card.mode === 'approve_run_node'))?.id;
    // 历史审批卡：已被替换、目标节点已删除、全部已运行，或提案已作废时，
    // 在恢复阶段直接结算为「已过期」，不进入待审批 dock。
    data.messages.forEach((message) => {
      if (message.role !== 'assistant' || !Array.isArray(message.metadata?.asks)) return;
      const proposal = message.metadata?.proposal;
      message.metadata.asks.forEach((card) => {
        if (card.mode !== 'approve_run_node') return;
        const key = `${message.id}:${card.id}`;
        if (restoredAnswers[key]) return;
        const targetIds = approvalTargetIds(
          card,
          proposal,
          (nodeId) => lastIdMapRef.current[nodeId] || nodeId,
        );
        if (message.id === lastApprovalId && !shouldAutoExpireRunApproval(liveNodes, targetIds, proposal?.status)) {
          const verified = data.verifiedApproval;
          if (proposal?.status === 'pending' && verified?.messageId === message.id) {
            const scope = restoreRunScope(live, targetIds, verified.baseline);
            if (scope) {
              runScopeRef.current.set(key, scope);
              verifiedProposalId = proposal.id;
              return;
            }
          }
        }
        restoredAnswers[key] = {
          cardId: card.id,
          mode: 'approve_run_node',
          ...(card.question ? { question: card.question } : {}),
          selected: [proposal?.reason === '已手动运行' ? '已手动运行' : '已过期'],
        };
        if (proposal?.status === 'pending') {
          expiredProposalIds.add(proposal.id);
          void persistProposalOutcome(proposal.id, diskProposalOutcome({ status: 'expired' }))
            .then(() => {
              if (epoch === sessionEpochRef.current && activeStreamIdRef.current === loadStream)
                setActiveJob(current => current?.id === proposal.jobId ? null : current);
            }).catch(() => {
              if (epoch === sessionEpochRef.current && activeStreamIdRef.current === loadStream)
                setError('审批过期状态同步失败，请重新打开会话核对。');
            });
        } else if (proposal?.jobId && message.id === lastApprovalId && proposal.status !== 'discarded' && proposal.status !== 'expired') {
          // 已批准、答卡请求尚未送达时刷新：只收口原作业的等待，不回退执行状态或重提媒体。
          void readAgentJob(proposal.jobId).then(job => {
            if (job.status === 'waiting_approval' && job.conversation_id === id && job.result?.proposalId === proposal.id)
              return ackAgentJob(job.id, 'finish', { result: { proposalId: proposal.id, proposalStatus: proposal.status } });
          }).catch(() => {
            if (epoch === sessionEpochRef.current && activeStreamIdRef.current === loadStream)
              setError('未能核实已处理的审批，请重新打开会话核对。');
          });
        }
      });
    });
    askHistoryRef.current = restoredHistory;
    previousBatchRef.current = { ask: '', approval: '' };
    askedRef.current = new Set(Object.keys(restoredAnswers));
    setAskAnswers(restoredAnswers);
    setMessages(
      data.messages.flatMap((message, historySeq) => {
        if (message.role === 'user' && !message.content.trim()) return [];
        const storedPlaybookId = typeof message.metadata?.playbookId === 'string'
          ? message.metadata.playbookId.trim()
          : '';
        const storedSkillLabel = typeof message.metadata?.skillLabel === 'string' && message.metadata.skillLabel.trim()
          ? message.metadata.skillLabel.trim()
          : storedPlaybookId
            ? (
              agentPlaybooks.find((item) => item.id === storedPlaybookId)?.title
              || canvasSkillRegistry.find((item) => item.id === storedPlaybookId)?.name
              || storedPlaybookId
            )
            : undefined;
        return [{
          id: message.id,
          role: message.role,
          content: message.content,
          createdAt: message.created_at,
          historySeq,
          elapsedMs: Number(message.metadata?.elapsedMs) || undefined,
          versions: deliveredVersions(message.metadata),
          turnDone: !message.metadata?.error,
          createdMediaIds: message.metadata?.createdMediaIds?.map(id => message.metadata.proposal?.idMap?.[id] || id),
          thinking: typeof message.metadata?.thinking === 'string' ? message.metadata.thinking : undefined,
          toolLogs: Array.isArray(message.metadata?.toolLogs) ? message.metadata.toolLogs : undefined,
          traceBlocks: Array.isArray(message.metadata?.traceBlocks) ? message.metadata.traceBlocks : undefined,
          askBinding: message.metadata?.askBinding,
          asks: Array.isArray(message.metadata?.asks) ? message.metadata.asks : undefined,
          ...(storedPlaybookId ? { playbookId: storedPlaybookId } : {}),
          ...(storedSkillLabel ? { skillLabel: storedSkillLabel } : {}),
        }];
      }),
    );
    replaceProposals(
      data.messages.flatMap((message) => {
        const proposal = message.metadata?.proposal;
        if (!proposal) return [];
        const reopened = proposalOnReopen(proposal, proposal.id === verifiedProposalId);
        return [{
          ...reopened,
          ...(expiredProposalIds.has(proposal.id) && reopened.status === 'pending'
            ? { status: 'expired' as const }
            : {}),
          messageId: message.id,
        }];
      }),
    );
    const lastUsage = [...data.messages].reverse().find((message) => message.role === 'assistant' && message.metadata?.contextUsage)?.metadata?.contextUsage;
    setContextUsage(lastUsage || null);
    const latestError = latestActiveConversationError(data.messages);
    setError(latestError);
    setNotice(expiredProposalIds.size ? '原审批已过期，节点或作业状态无法核对，请重新发起审批。' : '');
    setMenu('');
    hydratedConversationRef.current = data.conversation.id;
  }, [clearQueuedMessages, consumeSelection]);

  const refreshConversations = useCallback(async (canvasId: string) => {
    const sync = titleSyncRef.current;
    const revision = sync.revision;
    const epoch = sessionEpochRef.current;
    const items = await listAgentConversations(canvasId);
    if (epoch !== sessionEpochRef.current || revision !== sync.revision) return items;
    setConversations(items);
    const current = items.find(item => item.id === conversationIdRef.current);
    if (current?.title && !sync.editing && !sync.saving) setTitle(current.title);
    return items;
  }, []);

  const applyHomeLaunch = useCallback((payload: HomeAgentLaunchPayload) => {
    setOpen(true);
    setExpanded(false);
    setExpandedRect(null);
    setMenu('');
    if (payload.agentModel) {
      setAgentModel(writeStoredAgentModel(payload.agentModel));
    }
    if (payload.skillId && agentPlaybooks.some((item) => item.id === payload.skillId)) {
      setPlaybookId(payload.skillId);
    }
    if (payload.attachments?.length) {
      setAttachments(payload.attachments.map((file) => ({
        id: file.id,
        name: file.name,
        url: file.url,
        media: file.media,
      })));
    }
    if (payload.scriptMention) setHomeScriptMention(payload.scriptMention);
    setInput(payload.prompt || '');
    homeLaunchRef.current = payload;
    setHomeLaunchNonce((value) => value + 1);
  }, []);

  useEffect(() => {
    const onLaunch = (event: Event) => {
      const detail = (event as CustomEvent<{ canvasId?: unknown }>).detail;
      const canvasId = String(detail?.canvasId || getCanvasSnapshot().canvasId || '');
      const payload = consumePendingHomeAgentLaunch(canvasId);
      if (payload) applyHomeLaunch(payload);
    };
    window.addEventListener(HOME_AGENT_LAUNCH_EVENT, onLaunch);
    return () => window.removeEventListener(HOME_AGENT_LAUNCH_EVENT, onLaunch);
  }, [applyHomeLaunch]);

  useEffect(() => {
    if (!visible) return;
    const canvasId = activeCanvasId || getCanvasSnapshot().canvasId;
    if (!canvasId) return;
    const payload = consumePendingHomeAgentLaunch(canvasId);
    if (payload) applyHomeLaunch(payload);
  }, [activeCanvasId, applyHomeLaunch, visible]);

  useEffect(() => {
    if (!visible) return;
    const next = getCanvasSnapshot().canvasId || '';
    if (next && next !== activeCanvasId) {
      syncCanvasBridge({ canvasId: next });
    }
  }, [activeCanvasId, visible]);

  useEffect(() => {
    if (!visible) return;
    const canvasId = activeCanvasId || getCanvasSnapshot().canvasId;
    if (!canvasId || loadedCanvasIdRef.current === canvasId) return;
    loadedCanvasIdRef.current = canvasId;
    clearConversationView({ clearList: true });
    const loadEpoch = sessionEpochRef.current;
    const loadStream = activeStreamIdRef.current;
    void refreshConversations(canvasId)
      .then((items) => {
        if (sessionEpochRef.current !== loadEpoch || activeStreamIdRef.current !== loadStream) return;
        if (items[0]) void showConversation(items[0].id);
      })
      .catch((loadError) => {
        if (sessionEpochRef.current !== loadEpoch || activeStreamIdRef.current !== loadStream) return;
        loadedCanvasIdRef.current = '';
        setError(loadError instanceof Error ? loadError.message : String(loadError));
      });
  }, [activeCanvasId, clearConversationView, refreshConversations, showConversation, visible]);

  useEffect(() => {
    if (!open) {
      dragDepthRef.current = 0;
      setFileDragOver(false);
      dropRangeRef.current = null;
      setDropCaret(null);
      return;
    }
    const resetDrag = () => {
      dragDepthRef.current = 0;
      setFileDragOver(false);
      dropRangeRef.current = null;
      setDropCaret(null);
    };
    window.addEventListener('dragend', resetDrag);
    window.addEventListener('drop', resetDrag);
    return () => {
      window.removeEventListener('dragend', resetDrag);
      window.removeEventListener('drop', resetDrag);
    };
  }, [open]);

  const startNewConversation = useCallback(() => {
    clearConversationView();
    setArtifactsOpen(false);
    setOpen(true);
  }, [clearConversationView]);

  const removeConversation = useCallback(
    async (id: string) => {
      try {
        await deleteAgentConversation(id);
        const canvasId = getCanvasSnapshot().canvasId;
        const items = await refreshConversations(canvasId);
        if (conversationId === id) {
          if (items[0]) await showConversation(items[0].id);
          else clearConversationView({ clearList: true });
        }
      } catch (deleteError) {
        setError(deleteError instanceof Error ? deleteError.message : String(deleteError));
      }
    },
    [clearConversationView, conversationId, refreshConversations, showConversation],
  );

  const saveConversationTitle = useCallback(async (id: string, draft: string) => {
    const sync = titleSyncRef.current;
    sync.saving++;
    try {
      const conversation = await renameAgentConversation(id, draft);
      sync.revision++; // 丢弃手动保存前发出的旧列表回包。
      if (conversationIdRef.current === id) setTitle(conversation.title);
      setConversations((items) =>
        items.map((item) => (item.id === conversation.id ? conversation : item)),
      );
    } catch (renameError) {
      setError(renameError instanceof Error ? renameError.message : String(renameError));
    } finally {
      sync.saving--;
    }
  }, []);

  const persistTitle = useCallback(async () => {
    setRenaming(false);
    if (conversationId) await saveConversationTitle(conversationId, title);
  }, [conversationId, title, saveConversationTitle]);

  const startHistoryRename = useCallback((id: string, currentTitle: string) => {
    renamingHistoryCommitRef.current = false;
    setRenamingHistoryId(id);
    setRenamingHistoryDraft(currentTitle || '');
  }, []);

  const cancelHistoryRename = useCallback(() => {
    renamingHistoryCommitRef.current = true;
    setRenamingHistoryId('');
    setRenamingHistoryDraft('');
  }, []);

  const commitHistoryRename = useCallback(async (id: string) => {
    if (renamingHistoryCommitRef.current) return;
    renamingHistoryCommitRef.current = true;
    const draft = renamingHistoryDraft.trim();
    const existing = conversations.find((item) => item.id === id);
    setRenamingHistoryId('');
    setRenamingHistoryDraft('');
    if (!id || !draft || (existing && draft === existing.title)) {
      renamingHistoryCommitRef.current = false;
      return;
    }
    try {
      await saveConversationTitle(id, draft);
    } finally {
      renamingHistoryCommitRef.current = false;
    }
  }, [conversations, renamingHistoryDraft, saveConversationTitle]);

  const updateProposal = useCallback((id: string, patch: Partial<ActionProposal>) => {
    replaceProposals((items) => items.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, [replaceProposals]);

  const applyProposalImpl = useCallback(
    async (proposal: ActionProposal, approvedNodeIds?: string[], onSubmitted?: (ids: string[]) => void,
      guard?: ReturnType<typeof submissionGuard>) => {
      if (proposal.status !== 'pending' && proposal.status !== 'exec_failed') return;
      const owner = captureCanvasOwner();
      const epoch = sessionEpochRef.current;
      const active = () => ownsCanvas(owner) && epoch === sessionEpochRef.current;
      const retryingFailed = proposal.status === 'exec_failed';
      if (retryingFailed && !onSubmitted) return;
      const approval = approvedNodeIds && approvedNodeIds.length ? approvedNodeIds : null;
      const released = new Set(approval || []);
      // 审批卡的节点已经落板。只放行本次选中的执行动作，不重放结构或改参动作。
      const candidates = retryingFailed ? retryRunActions(proposal, getCanvasSnapshot().nodes, lastIdMapRef.current)
        : onSubmitted ? proposal.actions.flatMap(action => action.type === 'execute_node_skill'
        ? [{ ...action, nodeId: lastIdMapRef.current[action.nodeId] || action.nodeId }] : []) : proposal.actions;
      const actions = actionsReleasedForApproval(candidates, released);
      if (!actions.length) {
        if (retryingFailed) setNotice('目标已变化，未再次提交。');
        return;
      }
      const runNodeIds = runNodeIdsOf(actions);
      if (runNodeIds.length && !onSubmitted) {
        manualWatchRef.current.clear();
        autoWatchRef.current.clear();
        runNodeIds.forEach((nodeId) => autoWatchRef.current.add(nodeId));
        wokenBatchSignaturesRef.current.delete([...runNodeIds].sort().join(','));
      }
      // 作业账本：批准即从「等用户」进「执行中」。失败不影响画布操作。
      // 重试不推进旧 Job，但必须复用原 Job（本地提案用提案 ID）核对每个收费槽位。
      const originalJobId = jobIdOfProposal(proposal);
      const proposalJobId = retryingFailed ? '' : originalJobId;
      const intentId = originalJobId || proposal.id;
      // 答卡会结束旧 job。由提交后的批准请求给新 job 登记监听，避免 execute 和 finish 竞争。
      if (proposalJobId && !onSubmitted) {
        void ackAgentJob(proposalJobId, 'execute', {
          stepTotal: runNodeIds.length || 1,
          result: { proposalId: proposal.id, runNodeIds },
        }).catch(() => { /* 账本失败不阻断 */ });
      }
      // 先把「已开始」写进库，再动画布：重开时 pending 才是可信的「一次都没开始」。
      // 写不上就照常应用；最坏情况是重开后这张 pending 复活，由用户自己判断要不要点。
      try {
        await persistProposalOutcome(proposal.id, { ...diskProposalOutcome(proposal), status: 'applying' });
      } catch {
        /* 留痕失败不阻断落板 */
      }
      if (!active()) return;
      const outcome = await runProposalApply({ ...proposal, actions }, {
        batchApply: async (actions, onProgress) => {
          const result = await batchApplyChanges(
            actions,
            onProgress,
            proposal.userMessage,
            conversationIdRef.current,
            [...citedNodesRef.current, ...effectedRef.current.map((node) => node.id)],
            // 每跑完一个节点就记一步：关页后从记到的步数继续，不重复执行。
            (step) => {
              if (!proposalJobId) return;
              void postAgentJobObservation(proposalJobId, {
                proposalId: proposal.id,
                nodeId: step.nodeId,
                outcome: step.status === 'failed'
                  ? 'failed'
                  : step.status === 'done' ? 'applied' : 'discarded',
                ...(step.message ? { error: step.message } : {}),
              }).catch(() => { /* 观察写不上不阻断 */ });
            },
            onSubmitted,
            guard,
            retryingFailed ? { retryOf: intentId } : intentId,
          );
          if (active() && (result.effected.length || result.changelog)) {
            updateProposal(proposal.id, { effectedNodes: result.effected, changelog: result.changelog });
            effectedRef.current = mergeEffectedNodes(effectedRef.current, result.effected);
          }
          return result;
        },
        update: (id, patch) => { if (active()) updateProposal(id, patch); },
        current: () => active() ? proposalsRef.current.find((item) => item.id === proposal.id) : undefined,
        persist: (current) => persistProposalOutcome(
          current.id,
          appliedStageOutcome(playbookIdRef.current, current),
        ),
        queue: writeQueueRef.current,
      }, retryingFailed);
      if (!active()) return;
      if (outcome !== 'rejected' && outcome.awaitingTask) {
        setNotice('已提交的任务仍在后台处理，请等待结果，不要重复运行。');
        refreshActiveJob();
        return;
      }
      // 工具明细不能一直挂着「等」。提案结算成什么，这批日志就跟着收口。
      const settled = proposalsRef.current.find((item) => item.id === proposal.id)?.status;
      if (settled === 'applied') updateProposal(proposal.id, { error: '' });
      if (guard?.expired) setNotice('审批范围已变化，未提交的节点请重新确认。');
      else if (outcome !== 'rejected') setNotice('');
      const logState = settled === 'failed' || settled === 'exec_failed'
        ? 'failed'
        : settled === 'applied' || settled === 'partial'
          ? 'done'
          : null;
      if (logState) {
        const messageId = proposalsRef.current.find((item) => item.id === proposal.id)?.messageId;
        if (messageId) setMessages((items) => items.map((item) => {
          if (item.id !== messageId || !item.toolLogs) return item;
          const settle = (logs: NonNullable<ChatTurn['toolLogs']>): NonNullable<ChatTurn['toolLogs']> =>
            logs.map((log) => log.state === 'queued' ? { ...log, state: logState } : log);
          return {
            ...item,
            toolLogs: settle(item.toolLogs),
            traceBlocks: item.traceBlocks?.map((block) => block.type === 'tools'
              ? { ...block, toolLogs: settle(block.toolLogs) } : block),
          };
        }));
      }
      if (proposalJobId && !onSubmitted) {
        void ackAgentJob(proposalJobId, logState === 'failed' ? 'fail' : 'finish', {
          result: { proposalId: proposal.id, status: settled || '' },
          ...(logState === 'failed' ? { error: proposalsRef.current.find(item => item.id === proposal.id)?.error || '作业执行失败' } : {}),
        }).catch(() => { /* 账本失败不阻断 */ });
        // 有逐步观察时不再写一条总观察，免得步数对不上；只有结构提案才记一条。
        if (!runNodeIds.length) {
          void postAgentJobObservation(proposalJobId, {
            proposalId: proposal.id,
            outcome: settled === 'failed' || settled === 'exec_failed' ? 'failed' : 'applied',
            effected: proposalsRef.current.find((item) => item.id === proposal.id)?.effectedNodes?.length || 0,
          }).catch(() => { /* 观察写不上不阻断 */ });
        }
        setActiveJob((current) => (current && current.id === proposalJobId ? null : current));
      }
      if (outcome !== 'rejected' && outcome.choices.length) setImpactChoice(outcome.choices);
      if (!approval && outcome !== 'rejected' && outcome.idMap) {
        const idMap = outcome.idMap;
        lastIdMapRef.current = { ...lastIdMapRef.current, ...idMap };
        const currentProposal = proposalsRef.current.find((item) => item.id === proposal.id);
        if (currentProposal) {
          void persistProposalOutcome(proposal.id, {
            ...diskProposalOutcome(currentProposal),
            idMap,
          }).catch(() => { /* idMap 写回失败不阻断落板 */ });
        }
        replaceProposals((items) => items.map((item) => (
          item.id !== proposal.id ? item : {
            ...item,
            actions: item.actions.map((act) => (
              act.type === 'execute_node_skill' && idMap[act.nodeId]
                ? { ...act, nodeId: idMap[act.nodeId] }
                : act
            )),
          }
        )));
        setMessages((items) => items.map((item) => !item.asks ? item : {
          ...item,
          asks: item.asks.map((card) => {
            if (card.mode !== 'approve_run_node' || !card.node_keys) return card;
            if (item.id !== currentProposal?.messageId || !card.node_keys.some(id => idMap[id])) return card;
            const next = { ...card, node_keys: card.node_keys.map((id) => idMap[id] || id) };
            // 临时 id 落成真 id 后，这张卡的授权范围要按新 id 重新记一次。
            rememberRunScope(item.id, next);
            return next;
          }),
        }));
      }
    },
    [jobIdOfProposal, refreshActiveJob, rememberRunScope, replaceProposals, updateProposal],
  );
  // 提案可能并行执行，且写回可能晚于 SSE 结束。
  const pendingCanvasRef = useRef<{ assistantId: string; ready: Promise<void> } | null>(null);
  // 只延后可见挂载。审批绑定、busy 与过期校验仍由真实的画布同步控制。
  const [approvalWait, setApprovalWait] = useState<typeof pendingCanvasRef.current>(null);
  useEffect(() => {
    if (!approvalWait) return;
    return waitForApprovalPreview(approvalWait.ready, () => {
      setApprovalWait(current => current === approvalWait ? null : current);
    });
  }, [approvalWait]);
  const applyingRef = useRef(0);
  const [applyingCount, setApplyingCount] = useState(0);
  const applyProposal = useCallback(async (...args: Parameters<typeof applyProposalImpl>) => {
    setApplyingCount(++applyingRef.current);
    try {
      return await applyProposalImpl(...args);
    } finally {
      setApplyingCount(--applyingRef.current);
    }
  }, [applyProposalImpl]);
  const applyRef = useRef(applyProposal);
  applyRef.current = applyProposal;

  const discardProposal = useCallback(
    (proposal: ActionProposal) => {
      updateProposal(proposal.id, { status: 'discarded' });
      void persistProposalOutcome(proposal.id, diskProposalOutcome({status: 'discarded'}))
        .catch(() => setError('丢弃提案未同步，请刷新核对状态。'));
      const jobId = jobIdOfProposal(proposal);
      if (jobId) {
        void postAgentJobObservation(jobId, {
          proposalId: proposal.id,
          outcome: 'discarded',
        }).catch(() => { /* 观察写不上不阻断 */ });
        setActiveJob((current) => (current && current.id === jobId ? null : current));
      }
    },
    [jobIdOfProposal, updateProposal],
  );

  const settleManualRunApproval = useCallback((messageId: string, card: AskCard, proposal?: ActionProposal) => {
    const key = `${messageId}:${card.id}`;
    askedRef.current.add(key);
    setAskAnswers((current) => ({
      ...current,
      [key]: {
        cardId: card.id,
        mode: 'approve_run_node',
        ...(card.question ? { question: card.question } : {}),
        selected: ['已手动运行'],
      },
    }));
    if (proposal) {
      const outcome = { status: 'discarded' as const, reason: '已手动运行' };
      updateProposal(proposal.id, outcome);
      const jobId = jobIdOfProposal(proposal);
      if (jobId && jobIdRef.current === jobId) jobIdRef.current = '';
      setActiveJob(current => jobId && current?.id === jobId ? null : current);
      // 现有 PATCH 在同一事务内只结束仍等待这张提案的作业。
      void persistProposalOutcome(proposal.id, diskProposalOutcome(outcome))
        .catch(() => setError('手动运行已完成，但审批记录同步失败。'));
    }
    setNotice('检测到节点已在画布手动运行，旧审批卡已自动关闭。');
  }, [jobIdOfProposal, updateProposal]);

  const expireRunApproval = useCallback((messageId: string, card: AskCard, proposal?: ActionProposal) => {
    const key = `${messageId}:${card.id}`;
    askedRef.current.add(key);
    setAskAnswers((current) => ({
      ...current,
      [key]: {
        cardId: card.id,
        mode: 'approve_run_node',
        ...(card.question ? { question: card.question } : {}),
        selected: ['已过期'],
      },
    }));
    if (proposal?.status === 'pending') {
      updateProposal(proposal.id, { status: 'expired' });
      void persistProposalOutcome(proposal.id, {
        ...diskProposalOutcome(proposal), status: 'expired',
      }).catch(() => { /* 重开时也会按最新批次和节点重新判定 */ });
    }
    setActiveJob((current) => (current && current.status === 'waiting_approval' ? null : current));
    setJobNoticeHidden(true);
  }, [updateProposal]);

  const replaceRunApproval = useCallback((nextId: string) => {
    const previous = pendingAskDock(messagesRef.current, askAnswersRef.current);
    if (previous.approvalId !== nextId && previous.approvals.length) {
      const proposal = proposalsRef.current.find((item) => item.messageId === previous.approvalId
        && item.actions.some((action) => action.type === 'execute_node_skill'));
      previous.approvals.forEach((card) => expireRunApproval(previous.approvalId, card, proposal));
    }
    for (const id of Object.keys(localRunCards)) {
      if (proposalsRef.current.some((item) => item.id === id && item.status === 'pending')) {
        updateProposal(id, { status: 'expired' });
      }
    }
    setLocalRunCards({});
  }, [expireRunApproval, localRunCards, updateProposal]);

  const queueImpact = useCallback((kind: 'redo' | 'replace') => {
    if (!impactChoice?.length) return;
    try {
      const actions = choiceActions(getCanvasSnapshot(), impactChoice, kind);
      const proposal: ActionProposal = {
        id: uid('proposal'),
        messageId: [...messagesRef.current].reverse().find(item => item.role === 'assistant')?.id,
        title: kind === 'redo' ? '原节点重做' : '新建替换',
        summary: kind === 'redo'
          ? '在原节点上再跑一次。生成仍需确认；失败或已废弃的节点不会重试。'
          : '新建节点承接原来的上游，旧节点标为废弃。新节点不会自动生成。',
        actions,
        status: 'pending',
        requiresApproval: true,
        generative: kind === 'redo',
        createdAt: Date.now(),
        inLibrary: false,
      };
      replaceProposals((items) => [...items, proposal]);
      setImpactChoice(null);
      // 重做的产出全是运行动作，服务端不会为它发审批卡；这里自己补一张，
      // 否则提案会停在「等审批卡」而根本没有卡可点。
      const nodeIds = actions.flatMap((action) => (action.type === 'execute_node_skill' ? [action.nodeId] : []));
      const card = kind === 'redo' ? approveRunCard(nodeIds) : null;
      if (card) {
        replaceRunApproval(proposal.id);
        rememberRunScope(proposal.id, card);
        incomingBatchRef.current = proposal.id;
        setLocalRunCards({ [proposal.id]: card });
      }
      if (kind === 'replace' && modeRef.current === 'auto') void applyRef.current(proposal);
    } catch (choiceError) {
      setError(choiceError instanceof Error ? choiceError.message : String(choiceError));
    }
  }, [impactChoice, rememberRunScope, replaceProposals, replaceRunApproval]);

  const dock = useMemo(() => pendingAskDock(messages, askAnswers), [messages, askAnswers]);
  const { questionId, questions, plan, showComposer } = dock;
  const localId = Object.keys(localRunCards).find((id) => proposals.some((p) => p.id === id && (p.status === 'pending' || p.status === 'exec_failed')));
  const approvalId = localId || dock.approvalId;
  const approvals = useMemo(() => localId ? [localRunCards[localId]] : dock.approvals, [localId, localRunCards, dock.approvals]);
  const nodeCount = localId ? localRunCards[localId].node_keys?.length : dock.nodeCount;
  const hasRunApproval = approvals.length > 0;
  const askBatch = plan || questions.length ? questionId : '';
  const approvalBatch = !plan && hasRunApproval && approvalWait?.assistantId !== approvalId ? approvalId : '';
  const pricingKey = visible && !plan && hasRunApproval ? `${activeCanvasId}:${approvalId}` : '';
  const [pricing, setPricing] = useState<{ key: string; table: MediaPriceTable }>();
  useEffect(() => {
    setPricing(undefined);
    if (!pricingKey) return;
    const controller = new AbortController();
    const { signal } = controller;
    // 每批读取一次公开单价，后续改参与勾选均在本地重算。失败时不回退到可能与服务端不同的内置价。
    void fetch('/api/config?fields=media_pricing', { signal, credentials: 'same-origin', cache: 'no-store' })
      .then(async response => response.ok ? (await response.json()).media_pricing : null)
      .catch(() => null)
      .then(table => {
        if (!signal.aborted) setPricing({ key: pricingKey, table: table || {} });
      });
    return () => controller.abort();
  }, [pricingKey]);
  useLayoutEffect(() => {
    const stack = dockStackRef.current;
    if (!open || !visible || !stack) return;
    const next = { ask: askBatch, approval: approvalBatch };
    const transition = dockTransition(previousBatchRef.current, next, incomingBatchRef.current);
    previousBatchRef.current = next;
    incomingBatchRef.current = '';
    const from = dockHeightRef.current;
    const to = stack.offsetHeight;
    dockHeightRef.current = to;
    if (!transition.resize || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // 只对已换好的单份 DOM 做过渡，结束后恢复自然高度，不保留可点击的旧卡片。
    const timing = { duration: 200, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' };
    const animations: Animation[] = [];
    if (from && from !== to) {
      animations.push(stack.animate([
        { height: `${from}px`, overflow: 'clip' }, { height: `${to}px`, overflow: 'clip' },
      ], timing));
    }
    stack.querySelectorAll<HTMLElement>(':scope > .canvas-agent-ask-dock').forEach(card => {
      if (card.classList.contains('canvas-agent-run-approval') ? transition.approval : transition.ask) {
        animations.push(card.animate([
          { opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'translateY(0)' },
        ], timing));
      }
    });
    return () => animations.forEach(animation => animation.cancel());
  }, [askBatch, approvalBatch, open, visible, portalRoot]);
  const saveState = useCanvasBridgeStore((state) => state.saveState);
  const agentRunning = !activityExpired && agentActivity?.status === 'running'
    && agentActivity.canvasId === activeCanvasId && agentActivity.conversationId === conversationId;
  const editingCard = savingEdit && savingEdit.canvasId === activeCanvasId
    && savingEdit.epoch === sessionEpochRef.current && runScopeRef.current.get(savingEdit.key) === savingEdit.expected
    && approvals.find(card => `${approvalId}:${card.id}` === savingEdit.key);
  const waitingForEditSave = editingCard && !streaming && !agentRunning && !applyingCount
    && (saveState === 'dirty' || saveState === 'saving');
  const canQueueApproval = waitingForEditSave && !savingEdit.request;
  const approvalBusy = runApprovalBusy(streaming || agentRunning, applyingCount, saveState) && !canQueueApproval;
  const progressRunning = useMemo(() => {
    if (!taskProgress) return false;
    if (autoWatchRef.current.size && getCanvasSnapshot().nodes.some(node =>
      autoWatchRef.current.has(node.id) && (node.running || /^(running|queued|processing)$/i.test(String(node.runStatus))))) return true;
    return (streaming || agentRunning) && !hasRunApproval && !plan && !questions.length;
  }, [taskProgress, canvasMutationRevision, streaming, agentRunning, hasRunApproval, plan, questions.length]);
  const approvalBlocked = useCallback(() => approvalBusy
    || runApprovalBusy(streamingRef.current, applyingRef.current, useCanvasBridgeStore.getState().saveState), [approvalBusy]);

  /**
   * 本地重做提案自己的审批卡。批准后显式传入本次放行的节点集：
   * 拒绝就放弃提案。
   */
  const requestProposalApply = useCallback((proposal: ActionProposal) => {
    if (proposal.status !== 'exec_failed') return applyProposal(proposal);
    if (approvalBlocked() || hasRunApproval || plan) {
      setNotice('请先完成当前审批或执行，再重试。');
      return;
    }
    const snapshot = getCanvasSnapshot();
    const card = approveRunCard(runNodeIdsOf(retryRunActions(proposal, snapshot.nodes, lastIdMapRef.current)));
    if (!card || snapshot.canvasId !== loadedCanvasIdRef.current) {
      setNotice('没有可重试的节点，请核对画布。');
      return;
    }
    rememberRunScope(proposal.id, card, snapshot);
    setLocalRunCards({ [proposal.id]: card });
  }, [applyProposal, approvalBlocked, hasRunApproval, plan, rememberRunScope]);

  const answerLocalRun = useCallback((proposalId: string, answer: AskAnswer, selectedIds: string[]) => {
    const card = localRunCards[proposalId];
    if (!card || approvalBlocked()) return;
    resumeFollowups();
    setLocalRunCards({});
    const proposal = proposalsRef.current.find((item) => item.id === proposalId);
    if (proposal?.status !== 'pending' && proposal?.status !== 'exec_failed') return;
    if (answer.selected[0] !== '批准' || answer.skipped) {
      if (proposal.status === 'pending') discardProposal(proposal);
      return;
    }
    const scope = runScopeRef.current.get(`${proposalId}:${card.id}`);
    const snapshot = getCanvasSnapshot();
    const released = approvedSubset(scope, snapshot, card.node_keys || [], selectedIds);
    if (!scope || !released.length) {
      if (proposal.status === 'pending') updateProposal(proposalId, { status: 'expired' });
      setNotice('审批范围已变化，请重新发起运行。');
      return;
    }
    anchorWatchRef.current = false;
    manualWatchRef.current.clear();
    autoWatchRef.current.clear();
    const epoch = sessionEpochRef.current;
    void applyRef.current(proposal, released, ids => {
      if (epoch !== sessionEpochRef.current) return;
      autoWatchRef.current = new Set(ids);
      wokenBatchSignaturesRef.current.delete([...ids].sort().join(','));
    }, submissionGuard(scope, released, snapshot.canvasId, () => epoch === sessionEpochRef.current));
  }, [approvalBlocked, discardProposal, localRunCards, resumeFollowups, updateProposal]);

  const refreshArtifacts = useCallback(async () => {
    if (!conversationId) {
      setArtifactFiles([]);
      return;
    }
    try {
      const response = await fetch(`/api/canvas-agent/conversations/${encodeURIComponent(conversationId)}/artifacts`, {
        credentials: 'same-origin',
      });
      const data = await response.json() as { files?: typeof artifactFiles };
      setArtifactFiles(Array.isArray(data.files) ? data.files : []);
    } catch {
      setArtifactFiles([]);
    }
  }, [conversationId]);

  useEffect(() => {
    if (artifactsOpen) void refreshArtifacts();
  }, [artifactsOpen, conversationId, refreshArtifacts]);

  useEffect(() => {
    setActivityExpired(false);
    if (!agentActivity || agentActivity.status !== 'running') return undefined;
    const elapsed = Date.now() - Number(agentActivity.updatedAt || Date.now());
    const remain = Math.max(0, 90_000 - elapsed);
    const timer = window.setTimeout(() => setActivityExpired(true), remain);
    return () => window.clearTimeout(timer);
  }, [agentActivity]);

  // done 不含版本回执。只为含产物链接的新回复补读原有历史，不重放消息、审批或滚动状态。
  const lastMessage = messages.at(-1);
  const receiptId = lastMessage?.awaitingReceipt ? lastMessage.id : '';
  const receiptText = receiptId ? lastMessage?.content : '';
  useEffect(() => {
    if (!conversationId || !receiptId || !receiptText) return;
    const epoch = sessionEpochRef.current;
    const stream = activeStreamIdRef.current;
    let disposed = false;
    void loadAgentConversation(conversationId).then(data => {
      if (disposed || epoch !== sessionEpochRef.current || stream !== activeStreamIdRef.current
        || data.conversation.id !== conversationId || data.conversation.canvas_id !== activeCanvasId) return;
      const saved = data.messages.at(-1);
      if (saved?.role !== 'assistant' || saved.content !== receiptText) return;
      const versions = deliveredVersions(saved.metadata);
      setMessages(items => items.map(item => item.id === receiptId && item.content === receiptText
        ? { ...item, versions, awaitingReceipt: false } : item));
    }).catch(() => { /* 无法确认交付版本时，保留定位链接 */ });
    return () => { disposed = true; };
  }, [conversationId, activeCanvasId, receiptId, receiptText]);

  const finishTurn = useCallback((assistantId: string) => {
    const elapsedMs = Math.max(0, Date.now() - startedAt.current);
    setMessages((items) =>
      items.map((item) => (item.id === assistantId ? { ...item, elapsedMs } : item)),
    );
  }, []);

  const handleAgentEvent = useCallback(
    (assistantId: string, event: CanvasAgentStreamEvent, streamId?: number, planReply = false) => {
      if (streamId !== undefined && activeStreamIdRef.current !== streamId) return;
      if (event.type === 'meta' || event.type === 'artifacts_updated' || event.type === 'ask' || event.type === 'done') {
        const progress = event.taskProgress;
        if (progress) setProgressCards(cards => placeProgress(cards, assistantId, progress));
      }
      if (event.type === 'meta' || event.type === 'delta' || event.type === 'done') {
        setError('');
        if (pendingFeedbackIdRef.current) {
          updateProposal(pendingFeedbackIdRef.current, { feedbackDeliveredAt: Date.now() });
          pendingFeedbackIdRef.current = '';
        }
      }
      if (event.type === 'delta' || event.type === 'tool' || event.type === 'ask' || event.type === 'proposal'
        || event.type === 'done' || event.type === 'error') {
        setMessages(items => items.map(item => {
          if (item.id !== assistantId) return item;
          const trace = advanceExecutionTrace(item, event);
          const awaitingReceipt = event.type === 'done' && /\]\(\s*(?:canvas:\/\/|\/uploads\/)/.test(trace.content);
          return { ...item, ...trace, awaitingReceipt, turnDone: event.type === 'done' };
        }));
      }
      if (event.type === 'meta') {
        if (event.conversationId) {
          conversationIdRef.current = event.conversationId;
          setConversationId(event.conversationId);
        }
        if (Array.isArray(event.citedNodes)) citedNodesRef.current = event.citedNodes;
        if (Array.isArray(event.effectedNodes)) effectedRef.current = event.effectedNodes;
        if (typeof event.hasActiveWorkflow === 'boolean') hasActiveWorkflowRef.current = event.hasActiveWorkflow;
        if (event.jobId) jobIdRef.current = event.jobId;
        if (event.conversationId && event.jobId && event.turnId) {
          const askBinding = {jobId:event.jobId, turnId:event.turnId};
          stopTargetRef.current = {conversationId:event.conversationId, ...askBinding};
          setMessages(items => items.map(item => item.id === assistantId ? { ...item, askBinding } : item));
        }
      } else if (event.type === 'anchors') {
        setAnchorHistory(Array.isArray(event.history) ? event.history : []);
      } else if (event.type === 'promptIndex') {
        setPromptIndexes((current) => ({ ...current, [assistantId]: event.index }));
      } else if (event.type === 'thinking') {
        setMessages((items) => items.map((item) => (item.id === assistantId
          ? { ...item, thinking: `${item.thinking || ''}${event.text}` }
          : item)));
      } else if (event.type === 'ask') {
        incomingBatchRef.current = assistantId;
        const idMap = lastIdMapRef.current;
        const mappedAsks = event.asks.map((card) => (
          card.mode === 'approve_run_node' && card.node_keys
            ? { ...card, node_keys: card.node_keys.map((id) => idMap[id] || id) }
            : card
        ));
        const pending = pendingCanvasRef.current;
        if (mappedAsks.some((card) => card.mode === 'approve_run_node')) {
          setApprovalWait(pending?.assistantId === assistantId ? pending : null);
          replaceRunApproval(assistantId);
        }
        setMessages((items) => items.map((item) => (
          item.id === assistantId
            ? {
              ...item,
              asks: mappedAsks,
            }
            : item
        )));
        const remember = () => {
          if (streamId !== undefined && activeStreamIdRef.current !== streamId) return;
          const cards = mappedAsks.filter(card => card.mode === 'approve_run_node');
          if (!cards.length) return;
          const snapshot = getCanvasSnapshot();
          for (const card of cards) rememberRunScope(assistantId, card, snapshot);
        };
        if (pending?.assistantId === assistantId) void pending.ready.then(remember, () => {});
        else remember();
      } else if (event.type === 'canvas_mutated') {
        // 聊天回执可能只有部分节点字段。等待画布 SSE 或补拉合并，期间沿用落板保护，禁止抢先过期或批准。
        const canvasId = loadedCanvasIdRef.current;
        const epoch = sessionEpochRef.current;
        const pending = pendingAskDock(messagesRef.current, askAnswersRef.current);
        const touched = pending.approvals.filter(card =>
          card.node_keys?.some(id => event.nodes.some(node => node.id === id)));
        setApplyingCount(++applyingRef.current);
        const ready = observeCanvasMutation(canvasId, event.updated_at).then(receipt => {
          if (!receipt?.before || epoch !== sessionEpochRef.current || canvasId !== loadedCanvasIdRef.current
            || receipt.after.updated_at !== event.updated_at) return;
          // 即使画布 SSE 先到，也用合并前的基准核对旧审批。不得捎带批准本地或其他来源的改动。
          for (const card of touched) {
            const ids = card.node_keys || [];
            const scope = runScopeRef.current.get(`${pending.approvalId}:${card.id}`);
            if (!runScopeMatches(scope, receipt.before.nodes, ids, receipt.before.connections)) continue;
            rememberRunScope(pending.approvalId, card, receipt.after);
          }
        }).finally(() => {
          if (pendingCanvasRef.current?.ready === ready) pendingCanvasRef.current = null;
          setApplyingCount(--applyingRef.current);
        });
        pendingCanvasRef.current = { assistantId, ready };
      } else if (event.type === 'artifacts_updated') {
        hasActiveWorkflowRef.current = true;
        void refreshArtifacts();
      } else if (event.type === 'context_usage') {
        setContextUsage({
          usedTokens: event.usedTokens,
          contextLimit: event.contextLimit,
          cacheReadTokens: event.cacheReadTokens,
          remainingPercent: event.remainingPercent,
        });
      } else if (event.type === 'proposal') {
        if (jobIdRef.current) proposalJobRef.current.set(event.proposal.id, jobIdRef.current);
        replaceProposals((items) => [...items, { ...event.proposal, messageId: assistantId }]);
        if (event.proposal.actions.some((action) => action.type === 'execute_node_skill')) {
          anchorWatchRef.current = true;
          anchorWatchStartedAt.current = Date.now();
          anchorWatchBaselineRef.current = new Set(
            getCanvasSnapshot().nodes.map((node) => String(node.id)),
          );
        }
        // 计划回执只确认方案。即使处于自动模式，含运行的提案也必须等用户另行批准。
        if (planReply && event.proposal.actions.some(action => action.type === 'execute_node_skill')) return;
        const autoApproveGenerated = approvalModeRef.current === 'auto'
          && event.proposal.actions.some((action) => action.type === 'execute_node_skill');
        if (autoApproveGenerated) {
          void applyRef.current(event.proposal, runNodeIdsOf(event.proposal.actions));
        } else if (!proposalWaitsForClick(modeRef.current, event.proposal)) {
          void applyRef.current(event.proposal);
        }
      } else if (event.type === 'error') {
        setError(event.error);
        const bridge = useCanvasBridgeStore.getState();
        if (bridge.agentActivity?.conversationId === conversationIdRef.current
          && bridge.agentActivity?.canvasId === loadedCanvasIdRef.current) bridge.setAgentActivity(null);
        // 模型侧失败（比如余额不足）时别再挂「这一轮还在进行中」。
        setActiveJob(null);
        jobIdRef.current = '';
        streamingRef.current = false;
        setStreaming(false);
        finishTurn(assistantId);
      } else if (event.type === 'done') {
        streamingRef.current = false;
        setStreaming(false);
        const bridge = useCanvasBridgeStore.getState();
        const activity = bridge.agentActivity;
        if (activity?.status === 'running' && activity.canvasId === loadedCanvasIdRef.current
          && activity.conversationId === conversationIdRef.current) bridge.setAgentActivity(null);
        deliverProposalDone(assistantId, finishTurn, () => {
          flushProposalWriteQueue(
            writeQueueRef.current,
            (id) => proposalsRef.current.find((item) => item.id === id),
            (current) => persistProposalOutcome(
              current.id,
              appliedStageOutcome(playbookIdRef.current, current),
            ),
          );
        });
        // 流结束就重读作业：done / waiting_approval 要立刻反映到横幅上。
        refreshActiveJob();
      }
    },
    [finishTurn, refreshActiveJob, refreshArtifacts, rememberRunScope, replaceProposals, replaceRunApproval, updateProposal],
  );

  // done/error 立即结束忙碌态。没有终帧的 EOF、断流也由本次请求的 finally 兜底。
  const beginAgentStream = useCallback((assistantId: string, planReply = false) => {
    stopTargetRef.current = null;
    let accepted = false;
    const streamId = ++activeStreamIdRef.current;
    const epoch = sessionEpochRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    streamingRef.current = true;
    setStreaming(true);
    startedAt.current = Date.now();
    const current = () => activeStreamIdRef.current === streamId && sessionEpochRef.current === epoch;
    const onEvent = (event: CanvasAgentStreamEvent) => {
      if (event.type === 'meta') accepted = true;
      if (current()) handleAgentEvent(assistantId, event, streamId, planReply);
    };
    const release = () => {
      if (!current() || abortRef.current !== controller) return;
      stopTargetRef.current = null;
      abortRef.current = null;
      streamingRef.current = false;
      setStreaming(false);
      void refreshConversations(getCanvasSnapshot().canvasId).catch(() => { /* 保留当前对话 */ });
    };
    return { controller, current, onEvent, release, accepted: () => accepted };
  }, [handleAgentEvent, refreshConversations]);

  const sendText = useCallback(
    async (
      raw: string,
      history: ChatTurn[],
      continueJobId?: string,
      retryBeforeSeq?: number,
      options?: {
        attachments?: ComposerAttachment[];
        playbookId?: string;
        preserveComposer?: boolean;
        queued?: QueuedFollowupMessage;
        wakeBatch?: { done: string[]; accept: () => void };
      },
    ) => {
      const text = raw.trim();
      const isFromQueue = Boolean(options?.preserveComposer);
      const sentAttachments = options?.attachments !== undefined
        ? options.attachments.slice()
        : attachmentsRef.current.slice();
      const sentPlaybookId = options?.playbookId !== undefined ? options.playbookId : playbookId;
      if (streaming || streamingRef.current || (!text && !sentPlaybookId && !continueJobId && !sentAttachments.length)) return;
      const regenerate = retryBeforeSeq !== undefined;
      const queued = options?.queued;
      const wake = options?.wakeBatch;
      if (wake && scheduledSend() !== 'wake') return;
      if (!queued && !wake) resumeFollowups();
      const draftText = queued ? queued.draftText : isFromQueue ? undefined
        : composerRef.current ? composerPlainText(composerRef.current) : '';
      if (!wake && !queued && (stoppingRef.current || queuedMessagesRef.current.length)) {
        const queue = queuedMessagesRef.current;
        const same = queue.find(item => item.draftText !== undefined && item.draftText === draftText
          && item.text === text && item.playbookId === sentPlaybookId
          && item.attachments.length === sentAttachments.length
          && item.attachments.every((a, i) => a.id === sentAttachments[i].id));
        if (same) {
          if (!pendingPrioritySendRef.current) replaceQueue(firstInQueue(queue, { ...same, retry: undefined }));
        } else {
          replaceQueue([...queue, { id: uid('queue'), text, attachments: sentAttachments, playbookId: sentPlaybookId,
            draftText, continueJobId, retryBeforeSeq }]);
        }
        return;
      }
      const snapshot = getCanvasSnapshot();
      const contextRatio = Math.min(
        100,
        Math.round((serializeCanvasContext(snapshot).length / 14_000) * 100),
      );
      const userMessage: ChatTurn = {
        id: uid('user'),
        role: 'user',
        content: text,
        createdAt: Date.now(),
        historySeq: historySeqRef.current++,
        contextRatio,
        ...(sentPlaybookId ? {
          playbookId: sentPlaybookId,
          skillLabel: agentPlaybooks.find((item) => item.id === sentPlaybookId)?.title
            || canvasSkillRegistry.find((item) => item.id === sentPlaybookId)?.name
            || sentPlaybookId,
        } : {}),
      };
      const assistantMessage: ChatTurn = {
        id: uid('assistant'),
        role: 'assistant',
        content: '',
        createdAt: Date.now(),
        historySeq: historySeqRef.current++,
      };
      setError('');
      setMenu('');
      // 执行反馈只在同一会话内、刷新前有效。重开会话时 proposal 变为 expired 且 error 被删，失败信息不可恢复。这是已知边界，不是遗漏。
      const feedback = regenerate ? undefined : pendingExecutionFeedback(proposals);
      const requestMessages = buildChronologicalHistory(
        feedback ? [...history, {
          id: uid('feedback'),
          role: 'user' as const,
          content: feedback.content,
          createdAt: Date.now(),
          historySeq: historySeqRef.current++,
        }] : history,
        askHistoryRef.current,
      );
      pendingFeedbackIdRef.current = feedback ? feedback.id : '';
      const pendingCancelMarker = pendingCancelMarkerRef.current;
      sendingQueueIdRef.current = queued?.id || '';
      const { controller, current, onEvent, release } = beginAgentStream(assistantMessage.id);
      let accepted = false;
      // 首个 SSE 事件才确认接单（全失效的自动通知可能仅返回 done）。
      const accept = () => {
        if (accepted || !current()) return;
        accepted = true;
        pendingCancelMarkerRef.current = false;
        if (queued) {
          pendingPrioritySendRef.current = null;
          replaceQueue(queuedMessagesRef.current.filter(item => item.id !== queued.id));
        }
        wake?.accept();
        if (sentPlaybookId) {
          sessionPlaybookRef.current = sentPlaybookId;
          hasActiveWorkflowRef.current = true;
        }
        // 普通追问不结算运行审批。答卡时按提案找到原作业。
        const previousJob = jobIdRef.current;
        if (previousJob && previousJob !== continueJobId) {
          jobIdRef.current = '';
          const pendingRun = proposalsRef.current.some((proposal) => proposal.status === 'pending'
            && jobIdOfProposal(proposal) === previousJob
            && proposal.actions.some((action) => action.type === 'execute_node_skill'));
          if (!pendingRun) void readAgentJob(previousJob).then(job => {
            if (job.conversation_id !== conversationIdRef.current || job.result?.superseded
              || (job.status !== 'running' && job.status !== 'waiting_approval')) return;
            return ackAgentJob(previousJob, 'finish', { result: { superseded: true } });
          }).catch(() => { /* 未核实作业仍在等待时不重复结算 */ });
        }
        setActiveJob(null);
        setJobNoticeHidden(false);
        // 请求在途时用户可能继续编辑，只清理本次发送的原草稿和附件。
        const root = composerRef.current;
        const sameDraft = draftText !== undefined && (!root || composerPlainText(root) === draftText)
          && playbookIdRef.current === sentPlaybookId
          && attachmentsRef.current.length === sentAttachments.length
          && attachmentsRef.current.every((file, i) => file.id === sentAttachments[i].id);
        if (sameDraft) {
          consumeSelection();
          closeMentionPreviews();
          setFrameBindings([]);
          if (root) {
            replaceComposerText(root, '');
            ensureSkillChip(root, null);
          }
          setPlaybookId('');
          setInput('');
          setMentionQuery(null);
          setAttachments([]);
        }
        revokeAttachmentUrls(sentAttachments.filter(file =>
          (sameDraft || !attachmentsRef.current.some(a => a.id === file.id))
          && !queuedMessagesRef.current.some(item => item.attachments.some(a => a.id === file.id))));
        if (title === '探索创作方向' && text && !wake) setTitle(resolveTaskTitle({ text }));
        setNotice('');
        setMessages(items => text && !regenerate ? [...items, userMessage, assistantMessage] : [...items, assistantMessage]);
      };
      try {
        await streamCanvasAgent({
          message: text,
          model: agentModel,
          // 回执单独存放，合并历史后再按原指令截断。排队或遇到 409 仍沿用同一边界。
          messages: regenerate ? requestMessages.filter(item => item.historySeq < retryBeforeSeq) : requestMessages,
          snapshot,
          conversationId: conversationId || undefined,
          playbookId: sentPlaybookId || undefined,
          mode: modeRef.current,
          approvalMode,
          ...(preferredModel ? { preferredModel } : {}),
          ...(sentAttachments.length ? { attachments: sentAttachments.map((file) => ({ url: file.url, media: file.media })) } : {}),
          // visionImages 会带上本批已完成的引用，未接单前不改变会话引用。
          citedNodeIds: wake ? [...new Set([...citedNodesRef.current, ...wake.done])] : citedNodesRef.current,
          ...(continueJobId ? { continueJobId } : {}),
          ...(regenerate ? { regenerate: true } : {}),
          ...(pendingCancelMarker ? { cancelMarker: { reason: 'user' } } : {}),
          signal: controller.signal,
          onEvent: event => {
            accept();
            onEvent(event);
          },
        });
      } catch (streamError) {
        if (!current() || controller.signal.aborted) return;
        pendingFeedbackIdRef.current = '';
        if (!accepted && wake) {
          // 两个唤醒入口共用冷却时间，避免 streaming 复位后立即再次抢占。
          wakeRetryAtRef.current = Date.now() + 5000;
          setPrioritySendNonce(n => n + 1);
        }
        if (!accepted && isConversationBusy(streamError)) {
          if (wake) return;
          const item = queued ?? {
            id: uid('queue'), text, attachments: sentAttachments, playbookId: sentPlaybookId,
            draftText, continueJobId, retryBeforeSeq,
          };
          const retry = nextBusyRetry(queued?.retry, Date.now());
          pendingPrioritySendRef.current = null;
          replaceQueue(firstInQueue(queuedMessagesRef.current, { ...item, retry }));
          setNotice(retry.retryAt === null
            ? '会话仍忙，消息已保留，请稍后点击「立即发送」。'
            : '上一轮回复仍在收尾，已加入队列稍后发送');
          return;
        }
        if (queued) pendingPrioritySendRef.current = null;
        setError(streamError instanceof Error ? streamError.message : String(streamError));
        if (accepted) finishTurn(assistantMessage.id);
      } finally {
        release();
        if (current()) sendingQueueIdRef.current = '';
      }
    },
    [
      agentModel,
      approvalMode,
      consumeSelection,
      conversationId,
      finishTurn,
      beginAgentStream,
      jobIdOfProposal,
      playbookId,
      preferredModel,
      proposals,
      replaceQueue,
      resumeFollowups,
      scheduledSend,
      streaming,
      title,
    ],
  );

  useEffect(() => {
    if (!hasRunApproval || !conversationId || !activeCanvasId) return;
    const submitted = (event: Event) => {
      const detail = (event as CustomEvent<{ canvasId: string; nodeId: string }>).detail;
      if (detail?.canvasId !== activeCanvasId || activeCanvasId !== loadedCanvasIdRef.current
        || conversationId !== conversationIdRef.current) return;
      const pending = pendingAskDock(messagesRef.current, askAnswersRef.current);
      const messageId = localId || pending.approvalId;
      const cards = localId ? [localRunCards[localId]] : pending.approvals;
      const proposal = proposalsRef.current.find(item => localId ? item.id === localId
        : item.messageId === messageId && item.actions.some(action => action.type === 'execute_node_skill'));
      if (proposal && proposal.status !== 'pending') return;
      const targets = cards.flatMap(card => {
        if (askedRef.current.has(`${messageId}:${card.id}`)) return [];
        // 卡片有明确范围时不能扩大到同一提案内的其他节点。
        return approvalTargetIds(card, card.node_keys?.length ? undefined : proposal, id => lastIdMapRef.current[id] || id);
      });
      if (watchManualApprovalTarget(autoWatchRef.current, wokenBatchSignaturesRef.current, targets, detail.nodeId)) {
        manualWatchRef.current.set(detail.nodeId, messageId);
      }
    };
    window.addEventListener('canvas-agent:manual-submitted', submitted);
    return () => window.removeEventListener('canvas-agent:manual-submitted', submitted);
  }, [activeCanvasId, conversationId, hasRunApproval, localId, localRunCards]);

  // 批准后盯着运行结果：全部生成完/失败后自动给模型发一条系统通知，
  // 避免模型在图片还没出来时就问「是否满意」。
  const runAutoWakeCheck = useCallback(() => {
    if ((!autoWatchRef.current.size && !anchorWatchRef.current) || streaming
      || scheduledSend() !== 'wake' || Date.now() < wakeRetryAtRef.current) return;
    const currentMessages = messagesRef.current;
    const currentAnswers = askAnswersRef.current;
    // 还有没答完的提问卡时别插一条自动通知，否则会把新一轮回复怼到用户答题中间。
    const latestAssistant = [...currentMessages].reverse().find((message) => message.role === 'assistant');
    const waitingForAnswer = Boolean(latestAssistant?.asks?.some((card) => (
      card.mode !== 'approve_run_node'
      && !currentAnswers[`${latestAssistant.id}:${card.id}`]
    )));
    if (waitingForAnswer) return;
    const snapshot = getCanvasSnapshot();
    if (!snapshot.canvasId || snapshot.canvasId !== loadedCanvasIdRef.current) return;
    const nodes = snapshot.nodes;
    const live = new Set(nodes.map(n => n.id));
    const watching = autoWatchRef.current;
    if (watching.size) {
      for (const id of watching) {
        if (live.has(id)) continue;
        watching.delete(id);
        manualWatchRef.current.delete(id);
      }
      if (!watching.size) {
        anchorWatchRef.current = false;
        return;
      }
    }
    const isWorkflowWakeup = Boolean(sessionPlaybookRef.current || playbookIdRef.current || hasActiveWorkflowRef.current);
    const watched = [...autoWatchRef.current];
    // 审批卡上的 id 可能对不上（临时 id/换版本）：仅在活跃制作流程中退化为按标题盯锚点节点。
    const anchorNodes = isWorkflowWakeup
      ? nodes.filter((node) => {
        const type = String(node.type || '');
        if (type !== 'generator' && type !== 'image') return false;
        if (mediaRunState(node) !== 'created') return false;
        if (anchorWatchBaselineRef.current.has(String(node.id || ''))) return false;
        return /三视图|主角|角色|对手|反派|邪修|场景|背景|神殿|废墟/.test(String(node.title || ''));
      }).map((node) => node.id)
      : [];
    const pendingApproval = [...currentMessages].reverse().find((message) => (
      message.role === 'assistant'
      && message.asks?.some((card) => (
        card.mode === 'approve_run_node'
        && !currentAnswers[`${message.id}:${card.id}`]
      ))
    ));
    const fallbackIds = isWorkflowWakeup && anchorWatchRef.current && Date.now() - anchorWatchStartedAt.current > 6000 ? anchorNodes : [];
    const wakeCandidates = watched.length ? watched : fallbackIds;
    const decision = evaluateAutoWake({
      watchedIds: watched,
      fallbackIds,
      nodes,
      hasPendingQuestion: waitingForAnswer,
      hasPendingApproval: Boolean(pendingApproval),
      streaming,
      wakeInFlight: autoWakeupRef.current,
      alreadyWoken: wokenBatchSignaturesRef.current.has([...wakeCandidates].sort().join(',')),
    });
    if (decision.action !== 'wake') return;
    const manual = manualWatchRef.current;
    const manuallySubmitted = manual.size > 0;
    if (manuallySubmitted && applyingRef.current) return;
    const labelOf = (nodeId: string) => nodes.find((node) => node.id === nodeId)?.title || nodeId;
    const typeOf = (nodeId: string) => String(nodes.find((node) => node.id === nodeId)?.type || '');
    const parts = [
      ...decision.done.map((nodeId) => `已生成：${labelOf(nodeId)}（id=${nodeId}，type=${typeOf(nodeId)}）`),
      ...decision.failed.map((nodeId) => `生成失败：${labelOf(nodeId)}（id=${nodeId}，type=${typeOf(nodeId)}）`),
    ];
    if (!parts.length) return;
    const wakeBatch = {
      done: decision.done,
      accept: () => {
        if (manuallySubmitted && approvalId) {
          const done = decision.done.filter(id => manual.get(id) === approvalId);
          const card = approvals[0];
          const proposal = proposalsRef.current.find(p => localId ? p.id === localId
            : p.messageId === approvalId && p.actions.some(a => a.type === 'execute_node_skill'));
          const resolve = (id: string) => lastIdMapRef.current[id] || id;
          if (done.length && card && !askedRef.current.has(`${approvalId}:${card.id}`) && proposal?.status === 'pending') {
            const targets = approvalTargetIds(card, card.node_keys?.length ? undefined : proposal, resolve);
            const remaining = targets.filter(id => live.has(id) && !done.includes(id));
            if (targets.length && !remaining.length) {
              settleManualRunApproval(approvalId, card, proposal);
              if (localId) setLocalRunCards({});
            } else if (remaining.length < targets.length) {
              const next = { ...card, node_keys: remaining };
              const scope = runScopeRef.current.get(`${approvalId}:${card.id}`);
              // 缩小范围时不能把用户后来改过的参数重新认作原审批内容。
              if (runScopeMatches(scope, nodes, targets, getCanvasSnapshot().connections)) rememberRunScope(approvalId, next);
              if (localId) setLocalRunCards({ [localId]: next });
              else setMessages(items => items.map(m => m.id !== approvalId ? m : {
                ...m, asks: m.asks?.map(a => a.id === card.id ? next : a),
              }));
              updateProposal(proposal.id, { actions: proposal.actions.filter(a =>
                a.type !== 'execute_node_skill' || !done.includes(resolve(a.nodeId))) });
              if (!localId) void persistProposalOutcome(proposal.id, { ...diskProposalOutcome(proposal), manualNodeIds: done })
                .catch(() => setError('剩余审批范围同步失败。'));
            }
          }
        }
        // 提交期间可能又登记了其他手动运行的节点，只结算本次监听。
        for (const id of watched) {
          autoWatchRef.current.delete(id);
          manualWatchRef.current.delete(id);
        }
        if (!autoWatchRef.current.size) {
          anchorWatchRef.current = false;
          anchorWatchBaselineRef.current.clear();
        }
        wokenBatchSignaturesRef.current.add(decision.signature);
      },
    };
    autoWakeupRef.current = true;
    const suffix = manuallySubmitted ? '。用户手动运行了上述节点，请核验并汇报结果，未运行的节点仍需单独审批。' : buildAutoWakeSuffix({
      hasFailed: decision.failed.length > 0,
      isWorkflowWakeup,
    });
    void sendText(`[[自动]] ${parts.join('；')}${suffix}`, currentMessages, undefined, undefined, {
      preserveComposer: true, attachments: [], playbookId: '', wakeBatch,
    }).finally(() => { autoWakeupRef.current = false; });
  }, [sendText, scheduledSend, streaming, approvalId, approvals, localId, rememberRunScope, settleManualRunApproval, updateProposal]);

  useEffect(() => {
    if (!visible) return;
    runAutoWakeCheck();
    const timer = window.setInterval(runAutoWakeCheck, 5000);
    return () => window.clearInterval(timer);
  }, [canvasMutationRevision, runAutoWakeCheck, visible, queuedMessages.length, prioritySendNonce]);

  // 刷新/切回会话后只读地问一次服务端：生成批次是否已完成但还没审图。
  // 只在非 streaming 时触发，按 conversationId + watchingNodeIds 去重，避免重复补发。
  useEffect(() => {
    if (!visible || !conversationId || streaming || hydratedConversationRef.current !== conversationId) return;
    if (checkedWakeupConversationRef.current === conversationId || scheduledSend() !== 'wake') return;
    const delay = wakeRetryAtRef.current - Date.now();
    if (delay > 0) {
      const timer = window.setTimeout(() => setPrioritySendNonce(n => n + 1), delay);
      return () => window.clearTimeout(timer);
    }
    const currentMessages = messagesRef.current;
    const currentAnswers = askAnswersRef.current;
    const latestAssistant = [...currentMessages].reverse().find((message) => message.role === 'assistant');
    const waitingForAnswer = Boolean(latestAssistant?.asks?.some((card) => (
      card.mode !== 'approve_run_node'
      && !currentAnswers[`${latestAssistant.id}:${card.id}`]
    )));
    if (waitingForAnswer) return;
    let cancelled = false;
    const checkPendingWakeup = async () => {
      const pending = await getPendingAgentWakeup(conversationId);
      if (cancelled || conversationIdRef.current !== conversationId
        || scheduledSend() !== 'wake' || Date.now() < wakeRetryAtRef.current) return;
      if (pending.hasActiveWorkflow) hasActiveWorkflowRef.current = true;
      if (!pending.needsWakeup) {
        checkedWakeupConversationRef.current = conversationId;
        // 重开时可能只完成了前几张；把整批交还现有的画布监听，不能只盯余下的节点。
        if (pending.watchingNodeIds.length && !autoWatchRef.current.size) {
          autoWatchRef.current = new Set(pending.watchingNodeIds);
        }
        return;
      }
      const isWorkflowWakeup = Boolean(
        pending.hasActiveWorkflow
        || sessionPlaybookRef.current
        || playbookIdRef.current
        || hasActiveWorkflowRef.current,
      );
      const ids = [...pending.completedIds, ...pending.failedIds];
      if (!ids.length) return;
      const signature = `${conversationId}:${[...ids].sort().join(',')}`;
      if (pendingWakeupRef.current.has(signature) || wokenBatchSignaturesRef.current.has([...ids].sort().join(','))) return;
      const wakeBatch = {
        done: pending.completedIds,
        accept: () => {
          checkedWakeupConversationRef.current = conversationId;
          pendingWakeupRef.current.add(signature);
          wokenBatchSignaturesRef.current.add([...ids].sort().join(','));
        },
      };
      const nodes = getCanvasSnapshot().nodes;
      const labelOf = (nodeId: string) => nodes.find((node) => node.id === nodeId)?.title || nodeId;
      const typeOf = (nodeId: string) => String(nodes.find((node) => node.id === nodeId)?.type || '');
      const parts = [
        ...pending.completedIds.map((nodeId) => `已生成：${labelOf(nodeId)}（id=${nodeId}，type=${typeOf(nodeId)}）`),
        ...pending.failedIds.map((nodeId) => `生成失败：${labelOf(nodeId)}（id=${nodeId}，type=${typeOf(nodeId)}）`),
      ];
      const suffix = buildAutoWakeSuffix({
        hasFailed: pending.failedIds.length > 0,
        isWorkflowWakeup,
      });
      void sendText(`[[自动]] ${parts.join('；')}${suffix}`, messagesRef.current, undefined, undefined, {
        preserveComposer: true, attachments: [], playbookId: '', wakeBatch,
      });
    };
    void checkPendingWakeup().catch(() => { /* 静默续接失败不影响当前会话 */ });
    return () => { cancelled = true; };
  }, [conversationId, sendText, streaming, visible, scheduledSend, queuedMessages.length, prioritySendNonce]);

  // 只检查当前批次。等待工具落板与临时 ID 映射完成，避免把新建中的节点误判为已删除。
  useEffect(() => {
    if (!visible || !hasRunApproval || streaming || agentRunning || applyingCount) return;
    const checkTargets = () => {
      if (streamingRef.current || applyingRef.current) return;
      const { canvasId, nodes } = getCanvasSnapshot();
      if (!canvasId || canvasId !== activeCanvasId || canvasId !== loadedCanvasIdRef.current) return;
      const pending = pendingAskDock(messagesRef.current, askAnswersRef.current);
      const cards = localId ? [localRunCards[localId]] : pending.approvals;
      const messageId = localId || pending.approvalId;
      const proposal = proposalsRef.current.find((item) => localId ? item.id === localId
        : item.messageId === messageId && item.actions.some((action) => action.type === 'execute_node_skill'));
      for (const card of cards) {
        if (askedRef.current.has(`${messageId}:${card.id}`)) continue;
        const ids = approvalTargetIds(card, proposal, (id) => lastIdMapRef.current[id] || id);
        if (!shouldAutoExpireRunApproval(nodes, ids, proposal?.status, 'live')) continue;
        if (localId) {
          if (proposal?.status === 'pending') updateProposal(localId, { status: 'expired' });
          setLocalRunCards({});
        } else {
          expireRunApproval(messageId, card, proposal);
        }
      }
    };
    checkTargets();
    const timer = window.setInterval(checkTargets, 5000);
    return () => window.clearInterval(timer);
  }, [activeCanvasId, agentRunning, applyingCount, approvalId, canvasMutationRevision, expireRunApproval,
    hasRunApproval, localId, localRunCards, streaming, updateProposal, visible]);

  const submitAsk = useCallback((messageId: string, answer: AskAnswer, selectedIds: string[]) => {
    const key = `${messageId}:${answer.cardId}`;
    if (streaming || askedRef.current.has(key) || approvalBlocked() || messageId !== approvalId) return;
    askedRef.current.add(key);
    resumeFollowups();
    setAskAnswers((current) => ({ ...current, [key]: answer }));
    const card = messages.find((item) => item.id === messageId)?.asks?.find((item) => item.id === answer.cardId);
    const cardNodeKeys = [...(card?.node_keys || [])]
      .map((id) => lastIdMapRef.current[id] || id)
      .filter(Boolean);
    const cardProposal = proposalsRef.current.find((proposal) => (
      proposal.messageId === messageId
      && proposal.actions.some((action) => (
        action.type === 'execute_node_skill'
        && (!cardNodeKeys.length || cardNodeKeys.includes(action.nodeId))
      ))
    ));
    const approving = answer.mode === 'approve_run_node' && answer.selected[0] === '批准' && !answer.skipped;
    const snapshot = approving ? getCanvasSnapshot() : null;
    const approvedScope = runScopeRef.current.get(key);
    let runNodes = snapshot ? approvedSubset(
      approvedScope, snapshot, cardNodeKeys, selectedIds.map(id => lastIdMapRef.current[id] || id),
    ) : [];
    if (snapshot && card && runNodes.length && allNodesAlreadyRunForApproval(snapshot.nodes, cardNodeKeys)) {
      settleManualRunApproval(messageId, card, cardProposal);
      return;
    }
    // 批准的对象是「那一刻看到的内容」。卡上的节点集或内容在批准前变过，这张卡就作废，
    // 不跑、也不假装批过。过期/拒绝都要结算提案，并且把答复发出去：
    // 只结算不发，服务端会一直以为卡还在等；只发不结算，本地 proposal 仍 pending。
    let effectiveAnswer = answer;
    if (answer.mode === 'approve_run_node') {
      const live = runNodes.length > 0;
      const settlement = settleRunCardAnswer(answer, live);
      effectiveAnswer = settlement.answer;
      if ((settlement.discard || answer.skipped) && cardProposal?.status === 'pending') {
        updateProposal(cardProposal.id, { status: settlement.expired ? 'expired' : 'discarded' });
      }
      if (settlement.expired) {
        setAskAnswers((current) => ({ ...current, [key]: effectiveAnswer }));
        setNotice('这张审批卡已过期，节点或引用内容已变化，请重新发起审批。');
        runNodes = [];
      } else if (settlement.discard) {
        setAskAnswers((current) => ({ ...current, [key]: effectiveAnswer }));
        runNodes = [];
      } else if (effectiveAnswer.skipped) {
        setAskAnswers((current) => ({ ...current, [key]: effectiveAnswer }));
        setNotice('已跳过本次运行审批，节点保持待运行状态。');
        runNodes = [];
      } else {
        setNotice(`已批准运行 ${runNodes.length}/${cardNodeKeys.length} 个节点，开始生成…`);
        anchorWatchRef.current = false;
        manualWatchRef.current.clear();
        autoWatchRef.current.clear();
        wokenBatchSignaturesRef.current.delete([...runNodes].sort().join(','));
      }
    }
    // 答卡会发一次新请求；上一轮的作业到这里就算结束，别留成永远「等用户」。
    const askJob = messagesRef.current.find(m => m.id === messageId)?.askBinding?.jobId;
    const previousJob = (cardProposal && jobIdOfProposal(cardProposal)) || askJob;
    if (jobIdRef.current === previousJob) jobIdRef.current = '';
    setActiveJob(null);
    setJobNoticeHidden(false);
    const historyItem: ChatTurn = {
      id: uid('ask'),
      role: 'user',
      content: '',
      createdAt: Date.now(),
      historySeq: historySeqRef.current++,
      askAnswer: effectiveAnswer,
    };
    const prior = askHistoryRef.current;
    askHistoryRef.current = [...prior, historyItem];
    const assistantMessage: ChatTurn = {
      id: uid('assistant'),
      role: 'assistant',
      content: '',
      createdAt: Date.now(),
      historySeq: historySeqRef.current++,
    };
    setMessages((items) => [...items, assistantMessage]);
    setError('');
    const { controller, current, onEvent, release, accepted } = beginAgentStream(assistantMessage.id);
    let nodesDispatched = false;
    void (async () => {
      let watchingNodeIds: string[] | undefined;
      if (runNodes.length && approvedScope && snapshot) {
        if (approvedScope.restored) {
          const latest = (await loadAgentConversation(conversationIdRef.current)).verifiedApproval;
          if (!current()) return;
          if (latest?.messageId !== messageId || !restoreRunScope(snapshot, cardNodeKeys, latest.baseline)) {
            throw new Error('原审批或节点已变化，本次未提交，请重新打开会话核对。');
          }
        }
        const guard = submissionGuard(approvedScope, runNodes, snapshot.canvasId, current);
        const pending = proposalsRef.current.find((proposal) => (
          proposal.messageId === messageId && proposal.status === 'pending'
          && proposal.actions.some((action) => (
            action.type === 'execute_node_skill'
            && (runNodes.includes(action.nodeId) || runNodes.includes(lastIdMapRef.current[action.nodeId] || ''))
          ))
        ));
        nodesDispatched = true;
        // 只等待整批 task_id 绑定；原执行 Promise 在后台继续结算提案、失败及逐步观察。
        watchingNodeIds = await new Promise<string[]>((submitted, reject) => {
          // 混合提案的结构已经落板，没有 pending 提案可挂。上面那张活卡校验保证：
          // 跑的就是卡上列出的这批节点，且内容仍是发出卡时的那一份。
          const execution = pending
            ? applyRef.current(pending, runNodes, submitted, guard)
            : batchApplyChanges(
              runNodes.map((nodeId) => ({ type: 'execute_node_skill', nodeId })),
              undefined,
              undefined,
              conversationIdRef.current,
              [...citedNodesRef.current, ...effectedRef.current.map((node) => node.id)],
              undefined,
              submitted,
              guard,
              previousJob || cardProposal?.id || key,
            );
          // 整批前置拒绝时不会进入 runner，也必须解除等待。
          void execution.then(() => submitted([]), reject);
        });
        if (!current()) return;
        if (guard.expired) {
          setNotice('审批范围已变化，未提交的节点请重新确认。');
          if (!watchingNodeIds.length) {
            effectiveAnswer = settleRunCardAnswer(answer, false).answer;
            historyItem.askAnswer = effectiveAnswer;
            setAskAnswers(items => ({ ...items, [key]: effectiveAnswer }));
            runNodes = [];
          }
        }
        manualWatchRef.current.clear();
        autoWatchRef.current = new Set(watchingNodeIds);
        anchorWatchRef.current = false;
        wokenBatchSignaturesRef.current.delete([...watchingNodeIds].sort().join(','));
      }
      const latestSnapshot = getCanvasSnapshot();
      if (runNodes.length) {
        const generatedNow = runNodes.filter((id) => (
          mediaRunState(latestSnapshot.nodes.find((n) => n.id === id)) === 'generated'
        ));
        if (generatedNow.length) {
          citedNodesRef.current = [...new Set([...citedNodesRef.current, ...generatedNow])];
        }
      }
      await streamCanvasAgent({
        message: '',
        model: agentModel,
        askAnswer: effectiveAnswer,
        askBinding: messagesRef.current.find(m => m.id === messageId)?.askBinding,
        watchingNodeIds,
        messages: buildChronologicalHistory(messages, prior),
        snapshot: latestSnapshot,
        conversationId: conversationId || undefined,
        playbookId: sessionPlaybookRef.current || playbookId || undefined,
        mode: modeRef.current,
        approvalMode,
        ...(preferredModel ? { preferredModel } : {}),
        citedNodeIds: citedNodesRef.current,
        signal: controller.signal,
        onEvent,
      });
    })().catch((streamError) => {
      if (current()) {
        if (!controller.signal.aborted) {
          if (!accepted() && isConversationBusy(streamError)) setNotice('上一轮回复仍在收尾，请稍后再确认。');
          else setError(streamError instanceof Error ? streamError.message : String(streamError));
          if (!nodesDispatched && !accepted()) {
            if (cardProposal?.status === 'pending') updateProposal(cardProposal.id, { status: 'pending' });
            askedRef.current.delete(key);
            setAskAnswers((current) => {
              const next = { ...current };
              delete next[key];
              return next;
            });
            askHistoryRef.current = prior;
          }
          setMessages((items) => items.filter((item) => (
            item.id !== assistantMessage.id || Boolean(item.content) || Boolean(item.thinking) || Boolean(item.toolLogs?.length || item.traceBlocks?.length)
          )));
        }
        finishTurn(assistantMessage.id);
      }
    }).finally(release);
  }, [
    agentModel,
    approvalBlocked,
    approvalId,
    approvalMode,
    conversationId,
    updateProposal,
    finishTurn,
    beginAgentStream,
    jobIdOfProposal,
    messages,
    playbookId,
    preferredModel,
    resumeFollowups,
    settleManualRunApproval,
    streaming,
  ]);

  const submitAsks = useCallback((messageId: string, answers: AskAnswer[]) => {
    const keys = answers.map((answer) => `${messageId}:${answer.cardId}`);
    if (streaming || streamingRef.current || !answers.length || keys.some((key) => askedRef.current.has(key))) return;
    resumeFollowups();
    keys.forEach((key) => askedRef.current.add(key));
    setAskAnswers((current) => {
      const next = { ...current };
      answers.forEach((answer) => { next[`${messageId}:${answer.cardId}`] = answer; });
      return next;
    });
    const askJob = messagesRef.current.find(m => m.id === messageId)?.askBinding?.jobId;
    if (jobIdRef.current === askJob) jobIdRef.current = '';
    setActiveJob(null);
    setJobNoticeHidden(false);
    const historyItem: ChatTurn = {
      id: uid('ask'),
      role: 'user',
      content: '',
      createdAt: Date.now(),
      historySeq: historySeqRef.current++,
      askAnswers: answers,
    };
    const prior = askHistoryRef.current;
    askHistoryRef.current = [...prior, historyItem];
    const assistantMessage: ChatTurn = {
      id: uid('assistant'),
      role: 'assistant',
      content: '',
      createdAt: Date.now(),
      historySeq: historySeqRef.current++,
    };
    setMessages((items) => [...items, assistantMessage]);
    setError('');
    const snapshot = getCanvasSnapshot();
    const history = buildChronologicalHistory(messages, prior);
    const { controller, current, onEvent, release, accepted } = beginAgentStream(assistantMessage.id, answers[0].mode === 'plan');
    void streamCanvasAgent({
      message: askUploadReferences(answers),
      model: agentModel,
      askAnswers: answers,
      askBinding: messagesRef.current.find(m => m.id === messageId)?.askBinding,
      messages: history,
      snapshot,
      conversationId: conversationId || undefined,
      playbookId: sessionPlaybookRef.current || playbookId || undefined,
      mode: modeRef.current,
      approvalMode,
      ...(preferredModel ? { preferredModel } : {}),
      citedNodeIds: citedNodesRef.current,
      signal: controller.signal,
      onEvent,
    }).catch((streamError) => {
      if (current()) {
        if (!controller.signal.aborted) {
          if (!accepted() && isConversationBusy(streamError)) setNotice('上一轮回复仍在收尾，请稍后再确认。');
          else setError(streamError instanceof Error ? streamError.message : String(streamError));
          if (accepted()) { finishTurn(assistantMessage.id); return; }
          keys.forEach((key) => askedRef.current.delete(key));
          setAskAnswers((current) => {
            const next = { ...current };
            keys.forEach((key) => { delete next[key]; });
            return next;
          });
          askHistoryRef.current = prior;
          setMessages((items) => items.filter((item) => (
            item.id !== assistantMessage.id || Boolean(item.content) || Boolean(item.thinking) || Boolean(item.toolLogs?.length || item.traceBlocks?.length)
          )));
        }
        finishTurn(assistantMessage.id);
      }
    }).finally(release);
  }, [
    agentModel,
    approvalMode,
    conversationId,
    finishTurn,
    beginAgentStream,
    messages,
    playbookId,
    preferredModel,
    resumeFollowups,
    streaming,
  ]);

  useLayoutEffect(() => {
    if (!frameBindings.length) return;
    const live = activeFrameBindings(composerRef.current, frameBindings, sessionEpochRef.current);
    if (live.length !== frameBindings.length) setFrameBindings(live);
  }, [input, frameBindings, open, visible, showComposer]);

  const syncComposer = useCallback(() => {
    const root = composerRef.current;
    if (!root) return;
    const text = composerPlainText(root);
    const chip = root.querySelector(':scope > [data-skill-chip]');
    if (!text && !root.querySelector('.canvas-agent-mention-pill')) {
      const leftovers = [...root.childNodes].filter((node) => node !== chip);
      if (leftovers.length) {
        leftovers.forEach((node) => node.remove());
        if (document.activeElement === root) {
          if (chip) placeCaretAfter(chip);
          else {
            const range = document.createRange();
            range.setStart(root, 0);
            range.collapse(true);
            const selection = window.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
          }
        }
      }
    }
    if (playbookIdRef.current && !root.querySelector(':scope > [data-skill-chip]')) setPlaybookId('');
    setInput(text);
    setMentionQuery(caretQuery(root));
  }, []);

  const fillComposer = useCallback((text: string) => {
    closeMentionPreviews();
    const root = composerRef.current;
    if (root) replaceComposerText(root, text);
    setInput(text);
    setMentionQuery(null);
  }, []);

  useEffect(() => {
    const root = composerRef.current;
    if (!root) return;
    const title = playbookId
      ? (agentPlaybooks.find((item) => item.id === playbookId)?.title || playbookId)
      : null;
    const skillChanged = appliedSkillRef.current !== playbookId;
    appliedSkillRef.current = playbookId;
    const hadChip = !!root.querySelector(':scope > [data-skill-chip]');
    ensureSkillChip(root, title);
    if (title && !hadChip && skillChanged) {
      root.focus();
      const chip = root.querySelector(':scope > [data-skill-chip]');
      if (chip) placeCaretAfter(chip);
    }
  }, [playbookId, visible]);

  const addMention = useCallback((item: MentionInsert) => {
    const root = composerRef.current;
    if (!root) return;
    root.focus();
    insertMentionPill(root, item);
    setInput(composerPlainText(root));
    setMentionQuery(null);
  }, []);

  useEffect(() => {
    if (!visible || !open || !homeScriptMention) return;
    addMention({
      kind: 'node',
      id: homeScriptMention.id,
      label: homeScriptMention.title,
      ...(homeScriptMention.thumb ? { thumb: homeScriptMention.thumb } : {}),
      ...(homeScriptMention.preview ? { preview: homeScriptMention.preview } : {}),
    });
    setHomeScriptMention(null);
  }, [addMention, homeScriptMention, open, visible]);

  useEffect(() => {
    if (!visible || !open || streaming || !homeLaunchRef.current) return;
    const payload = homeLaunchRef.current;
    if (getCanvasSnapshot().canvasId !== payload.canvasId) return;
    // canvasId 变化可能触发 clearConversationView；把 home 选择的 skill 再兜一次。
    if (payload.skillId && playbookId !== payload.skillId) {
      setPlaybookId(payload.skillId);
      return;
    }
    homeLaunchRef.current = null;
    void (async () => {
      const allAttachments: ComposerAttachment[] = (payload.attachments || []).map((file) => ({
        id: file.id,
        name: file.name,
        url: file.url,
        media: file.media,
      }));
      const imageAttachments = allAttachments.filter((file) => file.media === 'image');
      const nonImageAttachments = allAttachments.filter((file) => file.media !== 'image');
      const nodeTokens: string[] = [];
      const fallbackAttachments: ComposerAttachment[] = [];
      const nodeizedAttachments: ComposerAttachment[] = [];
      if (imageAttachments.length) {
        setMediaUploading(true);
        try {
          for (const att of imageAttachments) {
            try {
              const file = await homeAttachmentToFile(att);
              if (!file) {
                fallbackAttachments.push(att);
                continue;
              }
              const created = await importMediaFilesForAgent([file]);
              const nodeId = String(created[0]?.id || '').trim();
              if (!nodeId) {
                fallbackAttachments.push(att);
                continue;
              }
              nodeTokens.push(`{{${nodeId}}}`);
              nodeizedAttachments.push(att);
            } catch {
              fallbackAttachments.push(att);
            }
          }
        } finally {
          setMediaUploading(false);
        }
      }
      if (nodeizedAttachments.length) revokeAttachmentUrls(nodeizedAttachments);
      const remainingAttachments = [...fallbackAttachments, ...nonImageAttachments];
      setAttachments(remainingAttachments);
      const basePrompt = String(payload.prompt || '').trim();
      const missingTokens = nodeTokens.filter((token) => !basePrompt.includes(token));
      const finalPrompt = [missingTokens.join(' '), basePrompt].filter(Boolean).join(' ').trim();
      try {
        await sendText(finalPrompt, messages, undefined, undefined, {
          attachments: remainingAttachments,
          ...(payload.skillId ? { playbookId: payload.skillId } : {}),
        });
      } finally {
        setHomeScriptMention(null);
      }
    })();
  }, [activeCanvasId, homeLaunchNonce, messages, open, playbookId, sendText, streaming, visible]);

  useEffect(() => {
    const onAttach = (event: Event) => {
      const detail = (event as CustomEvent<{
        nodeIds?: unknown; sourceContexts?: Record<string, VideoFrameContext>; prompt?: unknown; autoSend?: boolean;
      }>).detail;
      const ids = Array.isArray(detail?.nodeIds)
        ? [...new Set(detail.nodeIds.map((id) => String(id || '').trim()).filter(Boolean))]
        : [];
      if (!ids.length) return;
      setMenu('');
      setOpen(true);
      const context = ids.length === 2 ? detail.sourceContexts?.[ids[1]] ?? detail.sourceContexts?.[ids[0]] : undefined;
      const quickPrompt = detail.autoSend === true && ids.length === 1 && typeof detail.prompt === 'string'
        && detail.prompt.includes(`{{${ids[0]}}}`) ? detail.prompt.trim() : undefined;
      setPendingAttach({ ids, epoch: sessionEpochRef.current, context, quickPrompt });
    };
    const onTryGuide = (event: Event) => {
      const detail = (event as CustomEvent<{ skillId?: unknown; prompt?: unknown }>).detail;
      const skillId = String(detail?.skillId || '').trim();
      const prompt = String(detail?.prompt || '').trim();
      if (!skillId || !prompt) return;
      setMenu('');
      setOpen(true);
      setPendingGuide({ skillId, prompt });
    };
    const onOpenScript = () => {
      setMenu('');
      setOpen(true);
      if (scriptInputRef.current) {
        scriptInputRef.current.click();
        return;
      }
      setPendingScriptPicker(true);
    };
    window.addEventListener('canvas-agent:attach-nodes', onAttach);
    window.addEventListener('canvas-agent:try-guide', onTryGuide);
    window.addEventListener('canvas-agent:open-script-upload', onOpenScript);
    return () => {
      window.removeEventListener('canvas-agent:attach-nodes', onAttach);
      window.removeEventListener('canvas-agent:try-guide', onTryGuide);
      window.removeEventListener('canvas-agent:open-script-upload', onOpenScript);
    };
  }, []);

  useEffect(() => {
    if (!open || !pendingAttach?.quickPrompt || pendingAttach.epoch !== sessionEpochRef.current) return;
    const { ids, epoch, quickPrompt } = pendingAttach;
    const canvasId = loadedCanvasIdRef.current;
    const stream = activeStreamIdRef.current;
    const busy = () => streamingRef.current || proposalsRef.current.some(p => p.status === 'pending'
      && p.actions.some(a => a.type === 'execute_node_skill'));
    if (busy()) {
      setPendingAttach(null);
      setNotice('请先完成当前回复或处理运行审批，再使用创作快捷操作。');
      return;
    }
    let cancelled = false;
    void waitForSavedTextNode(canvasId, ids[0]).catch(() => false).then(saved => {
      if (cancelled || epoch !== sessionEpochRef.current || canvasId !== loadedCanvasIdRef.current) return;
      setPendingAttach(null);
      if (!saved) return setNotice('正文尚未保存成功，请检查画布保存状态后重试。');
      if (stream !== activeStreamIdRef.current || busy()) return setNotice('当前任务已变化，请重新选择创作操作。');
      void sendText(quickPrompt, messagesRef.current, undefined, undefined, {
        preserveComposer: true, attachments: [], playbookId: '',
      });
    });
    return () => { cancelled = true; };
  }, [open, pendingAttach, sendText]);

  useEffect(() => {
    if (!open || !showComposer || !pendingAttach || pendingAttach.quickPrompt || !composerRef.current || pendingAttach.epoch !== sessionEpochRef.current) return;
    const { ids, epoch, context } = pendingAttach;
    const root = composerRef.current;
    const snapshot = getCanvasSnapshot();
    const byId = new Map(snapshot.nodes.map((node) => [node.id, node]));
    ids.forEach((id) => {
      const node = byId.get(id);
      if (!node) return;
      addMention({ kind: 'node', id, ...mentionLook(node) });
    });
    if (context && ids.every(id => byId.has(id))) {
      const [original, annotation] = ids.map(id => root.querySelector<HTMLElement>(
        `[data-mention-kind="node"][data-mention-id="${CSS.escape(id)}"]`,
      ));
      if (original && annotation) {
        setFrameBindings(previous => [
          ...previous.filter(item => item.annotation !== annotation),
          { original, annotation, epoch, context },
        ]);
      }
    }
    setPendingAttach(null);
    requestAnimationFrame(() => composerRef.current?.focus());
  }, [open, pendingAttach, addMention, visible, showComposer]);

  useEffect(() => {
    if (!pendingGuide || !showComposer) return;
    if (!open) {
      setOpen(true);
      return;
    }
    setPlaybookId(pendingGuide.skillId);
    setMenu('');
    const root = composerRef.current;
    if (!root) return;
    replaceComposerText(root, pendingGuide.prompt);
    setInput(pendingGuide.prompt);
    setPendingGuide(null);
    requestAnimationFrame(() => root.focus());
  }, [open, pendingGuide, showComposer]);

  useEffect(() => {
    if (!open || !pendingScriptPicker) return;
    const timer = window.setTimeout(() => {
      scriptInputRef.current?.click();
      setPendingScriptPicker(false);
    }, 160);
    return () => window.clearTimeout(timer);
  }, [open, pendingScriptPicker]);

  const importFilesIntoComposer = useCallback(async (rawFiles: FileList | File[], preferredRange?: Range | null) => {
    const files = [...(rawFiles || [])].filter(Boolean);
    if (!files.length) return;
    const extOf = (file: File) => (file.name.match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
    const isScriptFile = (file: File) => ['txt', 'md', 'docx', 'pdf'].includes(extOf(file));
    const isPsdFile = (file: File) => (
      extOf(file) === 'psd' ||
      file.type === 'image/vnd.adobe.photoshop' ||
      file.type === 'image/x-photoshop'
    );
    const isMediaFile = (file: File) => !isPsdFile(file) && (
      file.type.startsWith('image/') ||
      file.type.startsWith('video/') ||
      ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'svg', 'mp4', 'webm', 'mov', 'm4v', 'avi', 'mkv'].includes(extOf(file))
    );
    const entries: Array<{ index: number; file: File; kind: 'script' | 'media' }> = [];
    files.forEach((file, index) => {
      if (isScriptFile(file)) {
        entries.push({ index, file, kind: 'script' });
      } else if (isMediaFile(file)) {
        entries.push({ index, file, kind: 'media' });
      }
    });
    const skippedCount = files.length - entries.length;
    if (!entries.length) {
      setError('仅支持拖入或上传图片、视频及 .txt / .md / .docx / .pdf 文档。');
      return;
    }
    setError('');
    setMenu('');
    const scriptEntries = entries.filter((item) => item.kind === 'script');
    const mediaEntries = entries.filter((item) => item.kind === 'media');
    const scriptSummaries: Array<{ title: string; chars: number; lineCount: number; pages?: number; longScript: boolean }> = [];
    let importedMediaCount = 0;
    const root = composerRef.current;
    const anchor = root ? insertDropAnchor(root, preferredRange) : null;
    if (root) setInput(composerPlainText(root));
    try {
      const mentionByIndex = new Map<number, MentionInsert>();
      if (scriptEntries.length) {
        setScriptUploading(true);
        const canvasId = getCanvasSnapshot().canvasId;
        for (const entry of scriptEntries) {
          const form = new FormData();
          form.append('file', entry.file);
          form.append('canvasId', canvasId);
          const response = await fetch('/api/canvas-agent/upload-script', {
            method: 'POST',
            credentials: 'same-origin',
            body: form,
          });
          const data = await response.json() as {
            nodeId?: string;
            title?: string;
            fileName?: string;
            chars?: number;
            lineCount?: number;
            pages?: number;
            longScript?: boolean;
            error?: string;
            node?: Record<string, unknown>;
          };
          if (!response.ok || !data.nodeId || !data.title) {
            throw new Error(data.error || '脚本文档上传失败。');
          }
          if (data.node) applyServerCanvasMutation({ nodes: [data.node] });
          mentionByIndex.set(entry.index, {
            kind: 'node',
            id: data.nodeId,
            label: data.fileName || data.title || entry.file.name,
            thumb: '',
            preview: '',
          });
          scriptSummaries.push({
            title: data.fileName || data.title,
            chars: data.chars || 0,
            lineCount: data.lineCount || 0,
            pages: data.pages,
            longScript: Boolean(data.longScript),
          });
        }
      }
      if (mediaEntries.length) {
        setMediaUploading(true);
        setNotice('正在上传素材并同步到画布…');
        const created = await importMediaFilesForAgent(mediaEntries.map((item) => item.file));
        created.forEach((item, offset) => {
          const entry = mediaEntries[offset];
          if (!entry) return;
          mentionByIndex.set(entry.index, {
            kind: 'node',
            id: item.id,
            label: item.title,
            ...(item.thumb ? { thumb: item.thumb } : {}),
            preview: item.url,
            media: item.media,
          });
        });
        importedMediaCount = created.length;
      }
      const orderedMentions = entries
        .map((entry) => mentionByIndex.get(entry.index))
        .filter((item): item is MentionInsert => Boolean(item));
      if (root) {
        replaceAnchorWithMentions(root, anchor, orderedMentions);
        setInput(composerPlainText(root));
        setMentionQuery(null);
      }
      const skipText = skippedCount ? `（已跳过 ${skippedCount} 个不支持的文件）` : '';
      if (scriptSummaries.length === 1 && importedMediaCount === 0) {
        const s = scriptSummaries[0];
        setNotice(`已上传脚本节点「${s.title}」：${s.chars} 字符 / ${s.lineCount} 行${s.pages ? ` / ${s.pages} 页` : ''}${s.longScript ? '；超长剧本已完整保留，建议按集/幕拆分子文件' : ''}${skipText}`);
      } else {
        const parts: string[] = [];
        if (importedMediaCount) parts.push(`${importedMediaCount} 个媒体节点`);
        if (scriptSummaries.length) parts.push(`${scriptSummaries.length} 个脚本节点`);
        setNotice(`已同步到画布并插入引用：${parts.join('、')}${skipText}`);
      }
      requestAnimationFrame(() => composerRef.current?.focus());
    } catch (uploadError) {
      if (anchor && anchor.parentNode) {
        anchor.remove();
        syncComposer();
      }
      setError(uploadError instanceof Error ? uploadError.message : String(uploadError));
    } finally {
      if (anchor && anchor.parentNode) {
        anchor.remove();
        syncComposer();
      }
      setScriptUploading(false);
      setMediaUploading(false);
    }
  }, [syncComposer]);

  const composerMessage = useCallback(() => {
    const root = composerRef.current;
    const text = root ? composerPlainText(root) : input.trim();
    return withFrameContexts(text, activeFrameBindings(root, frameBindings, sessionEpochRef.current));
  }, [input, frameBindings]);

  const sendMessage = useCallback(() => {
    void sendText(composerMessage(), messages);
  }, [composerMessage, messages, sendText]);

  const retryFrom = useCallback(
    (assistantId: string) => {
      const index = messages.findIndex((item) => item.id === assistantId);
      const source = findRetrySourceMessage(messages, index);
      if (!source || (!source.content.trim() && !source.playbookId)) return;
      void sendText(source.content, messages, undefined, source.historySeq, {
        preserveComposer: true, attachments: [], playbookId: source.playbookId || '',
      });
    },
    [messages, sendText],
  );

  /**
   * 观察完、用户点「继续下一步」：同一份作业回到 running，再规划一步。
   * 不自动续跑：每一步都由人点，和取消标记那套语义一致。
   */
  const continueJob = useCallback((proposal: ActionProposal) => {
    if (streaming) return;
    const jobId = jobIdOfProposal(proposal);
    if (!jobId) return;
    const used = continueCountRef.current.get(jobId) || 0;
    if (used >= 3) {
      setNotice('这一轮已经连续推进 3 步了。直接说下一步要做什么，比继续更准。');
      return;
    }
    continueCountRef.current.set(jobId, used + 1);
    void sendText('', messages, jobId);
  }, [jobIdOfProposal, messages, sendText, streaming]);

  /**
   * 撤销这次应用：先出差异，再点一次才写盘。
   * 快照在服务端（线上那台阿里云），只还原这份提案碰过的节点/连线。
   */
  const requestRollback = useCallback(async (proposal: ActionProposal) => {
    if (streaming) return;
    try {
      if (rollbackConfirmId !== proposal.id) {
        const preview = await rollbackProposalApi(proposal.id, true);
        const summary = preview.summary;
        setRollbackConfirmId(proposal.id);
        setNotice(
          `撤销会删 ${summary.removedNodes.length} 个节点、恢复 ${summary.restoredNodes.length} 个节点、`
          + `边 −${summary.removedEdges}/+${summary.restoredEdges}。`
          + (summary.conflicts.length
            ? `其中 ${summary.conflicts.length} 个节点在应用后改过，撤销会覆盖。`
            : '')
          + '再点一次确认。',
        );
        return;
      }
      await rollbackProposalApi(proposal.id, false);
      setRollbackConfirmId('');
      window.location.reload();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }, [rollbackConfirmId, streaming]);

  // 列表状态仅作展示。逐节点重新核实，防止点击前、上一节点执行期间已被其他标签页提交。
  const resumeJobRun = useCallback(async (job: AgentJobView, nodes: string[]) => {
    if (!nodes.length || streaming || streamingRef.current) return;
    const owner = captureCanvasOwner();
    const epoch = sessionEpochRef.current;
    const streamId = ++activeStreamIdRef.current;
    const current = () => streamId === activeStreamIdRef.current && epoch === sessionEpochRef.current && ownsCanvas(owner);
    streamingRef.current = true;
    setJobNoticeHidden(true);
    setStreaming(true);
    setError('');
    try {
      for (const nodeId of nodes) {
        const live = await readAgentJob(job.id);
        if (!current() || live.status !== 'executing') return;
        if (!live.recovery || live.canvas_id !== owner.canvasId || live.conversation_id !== conversationIdRef.current
          || live.result?.proposalId !== job.result?.proposalId || !Array.isArray(live.result?.runNodeIds)) {
          throw new Error('未能核实当前作业的提交记录，已停止续跑。');
        }
        if (!remainingRunNodes(live.result.runNodeIds.map(String), live.observations, live.recovery).includes(nodeId)) continue;
        let observation: Promise<void> | undefined;
        const result = await batchApplyChanges(
          [{ type: 'execute_node_skill', nodeId }],
          undefined,
          undefined,
          conversationIdRef.current,
          [...citedNodesRef.current, ...effectedRef.current.map((node) => node.id)],
          (step) => {
            observation = postAgentJobObservation(job.id, {
              proposalId: String(job.result?.proposalId || ''),
              nodeId: step.nodeId,
              outcome: step.status === 'failed'
                ? 'failed'
                : step.status === 'done' ? 'applied' : 'discarded',
              ...(step.message ? { error: step.message } : {}),
            }).catch(() => { /* 观察写不上不阻断 */ });
          },
          undefined,
          undefined,
          job.id,
        );
        if (!current()) return;
        if (result.awaitingTask) return;
        if (result.failedExecution) {
          const error = result.failedExecution.message || '续跑执行失败';
          setError(error);
          await ackAgentJob(job.id, 'fail', { error, result: { resumed: true } }).catch(() => {});
          return;
        }
        await observation;
        if (!current()) return;
      }
      // jobs 接口按全部槽位与观察结算。不能因为面板循环结束就宣布在途的兄弟任务已完成。
    } catch (resumeError) {
      if (current()) setError(resumeError instanceof Error ? resumeError.message : String(resumeError));
    } finally {
      if (streamId === activeStreamIdRef.current) {
        streamingRef.current = false;
        setStreaming(false);
        if (current()) {
          setJobNoticeHidden(false);
          refreshActiveJob();
        }
      }
    }
  }, [streaming, refreshActiveJob]);

  const insertCanvasSelection = useCallback(() => {
    const snapshot = getCanvasSnapshot();
    const selected = snapshot.nodes.filter((node) => snapshot.selectedNodeIds.includes(node.id));
    const line = selected.length
      ? selected.map((node) => `${node.type}#${node.id}`).join('、')
      : '当前没有选中节点';
    const root = composerRef.current;
    if (root) {
      const has = composerPlainText(root).length > 0;
      root.append(document.createTextNode(`${has ? '\n' : ''}参考画布：${line}`));
      setInput(composerPlainText(root));
    }
    setMenu('');
  }, []);

  const locateNodeOnCanvas = useCallback((nodeId: string) => {
    if (nodeId) locateCanvasNode(nodeId);
  }, []);

  const stopStreaming = useCallback(async (): Promise<void> => {
    if (stoppingRef.current) return stoppingRef.current;
    const target = abortRef.current && stopTargetRef.current;
    stopTargetRef.current = null;
    manualStopRef.current = true;
    activeStreamIdRef.current += 1;
    pendingFeedbackIdRef.current = '';
    sendingQueueIdRef.current = '';
    abortRef.current?.abort();
    abortRef.current = null;
    pendingCancelMarkerRef.current = true;
    streamingRef.current = false;
    setStreaming(false);
    if (!target || target.conversationId !== conversationIdRef.current) return;
    let timer: number | undefined;
    const pending = Promise.race([
      cancelAgentTurn(target.conversationId, { jobId: target.jobId, turnId: target.turnId }).catch(() => {}),
      new Promise<void>(resolve => { timer = window.setTimeout(resolve, 2000); }),
    ]);
    stoppingRef.current = pending;
    try {
      await pending;
    } finally {
      window.clearTimeout(timer);
      if (stoppingRef.current === pending) {
        stoppingRef.current = null;
        setPrioritySendNonce(n => n + 1);
      }
    }
  }, []);

  const enqueueComposerMessage = useCallback(() => {
    const text = composerMessage();
    const queuedAttachments = attachmentsRef.current.slice();
    const queuedPlaybookId = playbookIdRef.current;
    if (!text && !queuedAttachments.length) return;
    consumeSelection();
    const item: QueuedFollowupMessage = {
      id: uid('queue'),
      text,
      attachments: queuedAttachments,
      playbookId: queuedPlaybookId,
    };
    replaceQueue([...queuedMessagesRef.current, item]);
    closeMentionPreviews();
    setFrameBindings([]);
    if (composerRef.current) {
      replaceComposerText(composerRef.current, '');
      ensureSkillChip(composerRef.current, null);
    }
    setInput('');
    setMentionQuery(null);
    setAttachments([]);
    setPlaybookId('');
    setMenu('');
  }, [composerMessage, consumeSelection, replaceQueue]);

  const removeQueuedMessage = useCallback((id: string) => {
    if (sendingQueueIdRef.current === id) return;
    const target = queuedMessagesRef.current.find(item => item.id === id);
    if (!target) return;
    const rest = queuedMessagesRef.current.filter(item => item.id !== id);
    if (pendingPrioritySendRef.current?.id === id) pendingPrioritySendRef.current = null;
    revokeAttachmentUrls(target.attachments.filter(file => !attachmentsRef.current.some(a => a.id === file.id)
      && !rest.some(item => item.attachments.some(a => a.id === file.id))));
    replaceQueue(rest);
    if (target.retry) setNotice('');
  }, [replaceQueue]);

  const sendQueuedNow = useCallback(async (id: string) => {
    const target = queuedMessagesRef.current.find(item => item.id === id);
    if (!target || sendingQueueIdRef.current === id) return;
    const epoch = sessionEpochRef.current;
    pendingPrioritySendRef.current = target;
    if (streamingRef.current || stoppingRef.current) await stopStreaming();
    if (epoch !== sessionEpochRef.current || pendingPrioritySendRef.current !== target) return;
    manualStopRef.current = false;
    replaceQueue(firstInQueue(queuedMessagesRef.current, target));
    setPrioritySendNonce(n => n + 1);
  }, [replaceQueue, stopStreaming]);

  const toggleFloating = useCallback(() => {
    if (floating) {
      setFloating(false);
      setMenu('');
      return;
    }
    const root = portalRoot;
    const panel = panelRef.current;
    if (root && panel) {
      const rootRect = root.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      const desired = {
        x: Math.max(12, panelRect.left - rootRect.left),
        y: Math.max(72, panelRect.top - rootRect.top),
      };
      const nextWidth = expanded
        ? Math.min(640, Math.max(360, root.clientWidth - 24))
        : width;
      const nextHeight = Math.min(560, Math.max(320, root.clientHeight - 96));
      const placement = resolveFloatingPlacement(
        root,
        panel,
        desired,
        nextWidth,
        nextHeight,
      );
      setFloatingPosition({ x: placement.x, y: placement.y });
      setFloatingHeight(placement.height);
    }
    setFloating(true);
    setMenu('');
  }, [expanded, floating, portalRoot, width]);

  const beginPanelDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if ((!floating && !expanded) || event.button !== 0) return;
      if (expanded && !floating && window.matchMedia('(max-width: 720px)').matches) return;
      if ((event.target as HTMLElement).closest('button,input,textarea,.canvas-agent-composer-input,.canvas-agent-menu')) return;
      const root = portalRoot;
      const panel = panelRef.current;
      if (!root || !panel) return;
      event.preventDefault();
      event.stopPropagation();
      const isExpandedFloating = expanded && !floating;
      const rootRect = root.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      const panelWidth = Math.round(panelRect.width);
      const panelHeight = Math.round(panelRect.height);
      const startX = event.clientX;
      const startY = event.clientY;
      const start = isExpandedFloating
        ? {
            x: Math.round(panelRect.left - rootRect.left),
            y: Math.round(panelRect.top - rootRect.top),
          }
        : { ...floatingPosition };
      const minX = 12;
      const minY = isExpandedFloating ? 12 : 72;
      const maxX = Math.max(minX, root.clientWidth - (isExpandedFloating ? panelWidth : panel.offsetWidth) - 12);
      const maxY = Math.max(minY, root.clientHeight - (isExpandedFloating ? panelHeight : panel.offsetHeight) - 12);
      let latest = start;
      let moved = false;
      let frame = 0;
      let finished = false;
      const capture = event.currentTarget;
      try { capture.setPointerCapture(event.pointerId); } catch { /* pointer capture is best effort */ }
      panel.classList.add('is-dragging');
      panel.style.willChange = 'transform';
      const paint = () => {
        frame = 0;
        panel.style.transform = `translate3d(${latest.x - start.x}px, ${latest.y - start.y}px, 0)`;
      };
      const finish = () => {
        if (finished) return;
        finished = true;
        if (frame) cancelAnimationFrame(frame);
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', finish, true);
        window.removeEventListener('pointercancel', finish, true);
        window.removeEventListener('blur', finish);
        capture.removeEventListener('lostpointercapture', finish);
        try { capture.releasePointerCapture(event.pointerId); } catch { /* already released */ }
        if (isExpandedFloating) {
          if (moved) {
            panel.style.transform = '';
            panel.style.left = `${latest.x}px`;
            panel.style.top = `${latest.y}px`;
            panel.style.width = `${panelWidth}px`;
            panel.style.height = `${panelHeight}px`;
            panel.style.right = 'auto';
            panel.style.bottom = 'auto';
            panel.style.marginInline = '0';
            setExpandedRect({ x: latest.x, y: latest.y, width: panelWidth, height: panelHeight });
          }
          panel.style.willChange = '';
          panel.classList.remove('is-dragging');
          return;
        }
        const placement = resolveFloatingPlacement(
          root,
          panel,
          latest,
          panel.offsetWidth,
          floatingHeight,
        );
        panel.style.transform = 'none';
        panel.style.left = `${placement.x}px`;
        panel.style.top = `${placement.y}px`;
        panel.style.height = `${placement.height}px`;
        panel.style.willChange = '';
        panel.classList.remove('is-dragging');
        setFloatingPosition({ x: placement.x, y: placement.y });
        setFloatingHeight(placement.height);
      };
      const move = (moveEvent: PointerEvent) => {
        if (finished) return;
        if ((moveEvent.buttons & 1) === 0) {
          finish();
          return;
        }
        moveEvent.preventDefault();
        moveEvent.stopPropagation();
        const next = {
          x: Math.min(maxX, Math.max(minX, Math.round(start.x + moveEvent.clientX - startX))),
          y: Math.min(maxY, Math.max(minY, Math.round(start.y + moveEvent.clientY - startY))),
        };
        if (next.x !== latest.x || next.y !== latest.y) {
          moved = true;
          latest = next;
          if (!frame) frame = requestAnimationFrame(paint);
        }
      };
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', finish, true);
      window.addEventListener('pointercancel', finish, true);
      window.addEventListener('blur', finish);
      capture.addEventListener('lostpointercapture', finish);
    },
    [expanded, floating, floatingHeight, floatingPosition, portalRoot],
  );

  const beginResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, direction: 'left' | 'right' | 'bottom' | 'corner' = 'left') => {
      if (event.button !== 0) return;
      const isExpandedFloating = expanded && !floating;
      if (isExpandedFloating && (direction === 'left' || window.matchMedia('(max-width: 720px)').matches)) return;
      event.preventDefault();
      event.stopPropagation();
      const root = portalRoot;
      const panel = panelRef.current;
      if (!panel) return;
      const rootRect = root?.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      const startLeft = rootRect ? Math.round(panelRect.left - rootRect.left) : 0;
      const startTop = rootRect ? Math.round(panelRect.top - rootRect.top) : 72;
      const startX = event.clientX;
      const startY = event.clientY;
      const startWidth = Math.round(panelRect.width);
      const startHeight = Math.round(panelRect.height);
      const maxWidth = isExpandedFloating
        ? Math.max(360, (root?.clientWidth || window.innerWidth) - startLeft - 12)
        : floating
          ? Math.max(360, Math.min(720, (root?.clientWidth || 900) - 24))
          : 680;
      const maxHeight = isExpandedFloating
        ? Math.max(320, (root?.clientHeight || window.innerHeight) - startTop - 12)
        : floating
          ? Math.max(320, Math.min(760, (root?.clientHeight || 800) - 24))
          : 760;
      let finished = false;
      let moved = false;
      const capture = event.currentTarget;
      try { capture.setPointerCapture(event.pointerId); } catch { /* best effort */ }
      panel.classList.add('is-resizing');
      let frame = 0;
      let pendingWidth = startWidth;
      let pendingHeight = startHeight;
      const paint = () => {
        frame = 0;
        if (isExpandedFloating) {
          panel.style.left = `${startLeft}px`;
          panel.style.top = `${startTop}px`;
          panel.style.right = 'auto';
          panel.style.bottom = 'auto';
          panel.style.marginInline = '0';
          panel.style.width = `${pendingWidth}px`;
          panel.style.height = `${pendingHeight}px`;
          return;
        }
        panel.style.width = `${pendingWidth}px`;
        if (floating) {
          panel.style.height = `${pendingHeight}px`;
        } else {
          root?.style.setProperty('--canvas-agent-reserved-width', `${pendingWidth}px`);
          if (typeof window === 'undefined' || window.innerWidth > 720) {
            document.documentElement.style.setProperty('--canvas-agent-dock-width', `${pendingWidth}px`);
          }
        }
      };
      const finish = () => {
        if (finished) return;
        finished = true;
        if (frame) cancelAnimationFrame(frame);
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', finish, true);
        window.removeEventListener('pointercancel', finish, true);
        window.removeEventListener('blur', finish);
        capture.removeEventListener('lostpointercapture', finish);
        try { capture.releasePointerCapture(event.pointerId); } catch { /* already released */ }
        panel.classList.remove('is-resizing');
        if (isExpandedFloating) {
          if (moved) {
            const finalWidth = Math.max(360, Math.round(pendingWidth));
            const finalHeight = Math.max(320, Math.round(pendingHeight));
            setExpandedRect({ x: startLeft, y: startTop, width: finalWidth, height: finalHeight });
          }
          return;
        }
        const finalWidth = panel.offsetWidth;
        const finalHeight = panel.offsetHeight;
        setWidth(Math.max(360, finalWidth));
        if (floating) {
          setFloatingHeight(Math.max(320, finalHeight));
          const placement = resolveFloatingPlacement(root!, panel, floatingPosition, finalWidth, finalHeight);
          panel.style.left = `${placement.x}px`;
          panel.style.top = `${placement.y}px`;
          setFloatingPosition({ x: placement.x, y: placement.y });
        }
      };
      const move = (moveEvent: PointerEvent) => {
        if (finished) return;
        if ((moveEvent.buttons & 1) === 0) {
          finish();
          return;
        }
        moveEvent.preventDefault();
        moveEvent.stopPropagation();
        let nextWidth = pendingWidth;
        let nextHeight = pendingHeight;
        if (!floating && !isExpandedFloating) {
          nextWidth = Math.max(360, Math.min(maxWidth, startWidth + startX - moveEvent.clientX));
        } else if (direction === 'right' || direction === 'corner') {
          nextWidth = Math.max(360, Math.min(maxWidth, Math.round(startWidth + moveEvent.clientX - startX)));
          if (direction === 'corner') {
            nextHeight = Math.max(320, Math.min(maxHeight, Math.round(startHeight + moveEvent.clientY - startY)));
          }
        } else if (direction === 'bottom') {
          nextHeight = Math.max(320, Math.min(maxHeight, Math.round(startHeight + moveEvent.clientY - startY)));
        }
        if (nextWidth !== pendingWidth || nextHeight !== pendingHeight) {
          moved = true;
          pendingWidth = nextWidth;
          pendingHeight = nextHeight;
          if (!frame) frame = requestAnimationFrame(paint);
        }
      };
      window.addEventListener('pointermove', move, true);
      window.addEventListener('pointerup', finish, true);
      window.addEventListener('pointercancel', finish, true);
      window.addEventListener('blur', finish);
      capture.addEventListener('lostpointercapture', finish);
    },
    [expanded, floating, floatingHeight, floatingPosition, portalRoot, width],
  );

  // 防抖期间只接收一次批准意图。实际派发仍走原来的保存门禁、全卡指纹和所选子集校验。
  useLayoutEffect(() => {
    if (!savingEdit || waitingForEditSave) return;
    setSavingEdit(undefined);
    if (!editingCard || approvalBlocked() || askedRef.current.has(savingEdit.key)) return;
    const live = getCanvasSnapshot();
    if (live.canvasId !== savingEdit.canvasId) return;
    if (savingEdit.request) {
      const { answer, selectedIds } = savingEdit.request;
      if (localId) answerLocalRun(localId, answer, selectedIds);
      else submitAsk(approvalId, answer, selectedIds);
    } else if (!runScopeMatches(savingEdit.expected, live.nodes, editingCard.node_keys || [], live.connections)) {
      setNotice('保存后检测到预期外的节点或上游变化，请核对画布并重新发起运行。');
    }
  }, [savingEdit, editingCard, waitingForEditSave, approvalBlocked,
    localId, approvalId, answerLocalRun, submitAsk]);

  const editRunParameter = (card: AskCard, nodeId: string, key: ApprovalControl['key'], value: string) => {
    const scopeKey = `${approvalId}:${card.id}`;
    if (approvalBlocked() || askedRef.current.has(scopeKey) || !approvals.includes(card)) {
      if (key === 'prompt') setNotice('当前审批暂不可编辑，已恢复原文。');
      return;
    }
    const ids = card.node_keys || [];
    const before = getCanvasSnapshot();
    if (!ids.includes(nodeId) || before.canvasId !== activeCanvasId ||
        !runScopeMatches(runScopeRef.current.get(scopeKey), before.nodes, ids, before.connections)) {
      setNotice('审批内容已变化，请重新发起运行。');
      return;
    }
    try {
      const patch = editApprovalParameter(nodeId, key, value);
      if (!Object.keys(patch).length) return;
      // 立即替换比对目标，不从重绘中的现场取值。保存结束和批准时都必须命中这份预期。
      const expected = expectedApprovalEdit(before, ids, nodeId, patch);
      runScopeRef.current.set(scopeKey, expected);
      setSavingEdit({ key: scopeKey, canvasId: before.canvasId, epoch: sessionEpochRef.current, expected });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '参数修改失败。');
    }
  };

  const approvalCollapsed = collapsedApprovalId === approvalId;
  const renderSnapshot = portalRoot && visible ? getCanvasSnapshot() : null;
  const previews = useMemo(() => {
    if (!approvalBatch || !renderSnapshot || renderSnapshot.canvasId !== activeCanvasId) return undefined;
    const ids = approvals.flatMap(card => card.node_keys || []);
    const { nodes, connections } = renderSnapshot;
    const previews = approvalNodePreviews(ids, nodes, connections);
    // 其他类型沿用旧预览，生图不能用历史 node.size 覆盖本次任务的尺寸。
    const ratios = new Map([
      ['square', '1:1'], ['portrait', '2:3'], ['landscape', '3:2'], ['portrait43', '3:4'],
      ['landscape43', '4:3'], ['story', '9:16'], ['wide', '16:9'], ['source', '原图比例'],
    ]);
    for (const node of nodes) {
      const preview = previews.get(node.id);
      if (!preview || node.type === 'video' || node.type === 'generator') continue;
      const ratio = preview.aspectRatio.trim() || String(node.ratio || '').trim();
      const size = node.resolution === 'custom' ? node.customSize || node.size : node.size;
      const resolution = preview.resolution === 'custom' ? '' : preview.resolution.trim();
      const dimensions = typeof size === 'string' || typeof size === 'number' ? String(size).trim() : '';
      const specs = [resolution];
      if (dimensions && dimensions.toLowerCase() !== resolution.toLowerCase()) specs.push(dimensions);
      previews.set(node.id, {
        ...preview,
        aspectRatio: ratio === 'custom' ? String(node.customRatio || '') : ratios.get(ratio) || ratio,
        resolution: specs.filter(Boolean).join(' · '),
      });
    }
    return previews;
  }, [visible, portalRoot, approvalBatch, approvals, activeCanvasId, canvasMutationRevision, saveState, applyingCount, savingEdit]);

  // 排队项留在原位直到收到首个 SSE，busy 只调整下次尝试时间。
  useEffect(() => {
    if (!visible || streaming) return;
    const lane = scheduledSend();
    if (lane !== 'priority' && lane !== 'queue') return;
    const next = pendingPrioritySendRef.current || queuedMessagesRef.current[0];
    if (!next) return;
    if (lane === 'queue') {
      if (!showComposer || error || impactChoice?.length || next.retry?.retryAt === null) return;
      const delay = (next.retry?.retryAt ?? 0) - Date.now();
      if (delay > 0) {
        const timer = window.setTimeout(() => setPrioritySendNonce(n => n + 1), delay);
        return () => window.clearTimeout(timer);
      }
    }
    void sendText(next.text, messagesRef.current, next.continueJobId, next.retryBeforeSeq, {
      queued: next, attachments: next.attachments, playbookId: next.playbookId, preserveComposer: true,
    });
  }, [error, showComposer, impactChoice, prioritySendNonce, queuedMessages, scheduledSend, sendText, streaming, visible]);

  useLayoutEffect(() => {
    if (!open || !visible || !showComposer || !portalRoot) {
      setComposerFocused(false);
      return;
    }
    // 节点拖动会 preventDefault，浏览器未必替输入框失焦。只处理当前画布上的真实操作。
    const pointer = (event: PointerEvent) => {
      tabFocusRef.current = false;
      const root = composerRef.current;
      const target = event.target;
      if (event.button === 0 && target instanceof Element && portalRoot.contains(target)
        && target.closest('#board .node') && root && document.activeElement === root
        && !isComposingRef.current) root.blur();
    };
    const key = (event: KeyboardEvent) => {
      tabFocusRef.current = event.type === 'keydown' && event.key === 'Tab' && !event.isComposing;
    };
    document.addEventListener('pointerdown', pointer, true);
    document.addEventListener('keydown', key, true);
    document.addEventListener('keyup', key, true);
    return () => {
      tabFocusRef.current = false;
      document.removeEventListener('pointerdown', pointer, true);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('keyup', key, true);
    };
  }, [open, visible, showComposer, portalRoot]);

  if (!portalRoot || !renderSnapshot) return null;
  // 超时仍可用同条建板日志的标题占位，不能拿它代替审批范围或参数。
  const approvalLabels = approvalBatch ? Object.fromEntries(
    messages.find(m => m.id === approvalBatch)?.toolLogs?.flatMap(log =>
      log.nodes?.map(node => [node.id, node.title]) || []) || [],
  ) : undefined;
  const renderNodes = renderSnapshot.nodes;
  const selectionEpoch = sessionEpochRef.current;
  const [ghost] = selectedNodeIds && showComposer && !composerFocused && !pendingAttach && !pendingGuide
    && !fileDragOver && !mediaUploading && !scriptUploading && renderSnapshot.canvasId === activeCanvasId
    ? selectionPreview(renderNodes, selectedNodeIds, input, consumedSelection)
    : [];
  const promoteSelection = () => {
    const root = composerRef.current;
    if (!root || !selectedNodeIds || !ghost || isComposingRef.current || dragDepthRef.current
      || selectionEpoch !== sessionEpochRef.current || loadedCanvasIdRef.current !== activeCanvasId
      || selectedNodeIds !== useCanvasBridgeStore.getState().selectedNodeIds) return false;
    const snapshot = getCanvasSnapshot();
    if (snapshot.canvasId !== activeCanvasId || snapshot.selectedNodeIds.length !== 1
      || snapshot.selectedNodeIds[0] !== ghost.id) return false;
    const items = selectionPreview(snapshot.nodes, selectedNodeIds, composerPlainText(root), consumedSelection);
    if (!items.length) return false;
    consumeSelection();
    replaceAnchorWithMentions(root, null, items);
    syncComposer();
    return true;
  };
  const assistantLinks = {
    canvasId: renderSnapshot.canvasId,
    onLocateNode: locateNodeOnCanvas,
    resolveMediaNodeId: mediaNodeResolver(renderNodes),
  };
  const mentionQueryText = (mentionQuery || '').toLowerCase();
  const mentionMatches = (label: string, id: string) => (
    !mentionQueryText || label.toLowerCase().includes(mentionQueryText) || id.toLowerCase().includes(mentionQueryText)
  );
  const mentionNodes = mentionQuery === null
    ? []
    : mentionCandidates(renderSnapshot).filter((item) => mentionMatches(item.label, item.id));
  const mentionModels = mentionQuery === null
    ? []
    : mentionModelCandidates(renderSnapshot.availableModels).filter((item) => mentionMatches(item.label, item.id));
  const mentionItems = [...mentionNodes, ...mentionModels];
  const pickerModels = mentionModelCandidates(renderSnapshot.availableModels);
  const floatingWidth = expanded
    ? Math.min(640, Math.max(360, portalRoot.clientWidth - 24))
    : width;
  const panelStyle = floating
    ? {
        width: floatingWidth,
        height: floatingHeight,
        left: floatingPosition.x,
        top: floatingPosition.y,
        right: 'auto',
        bottom: 'auto',
      }
    : expanded
      ? expandedRect
        ? {
            left: expandedRect.x,
            top: expandedRect.y,
            width: expandedRect.width,
            height: expandedRect.height,
            right: 'auto',
            bottom: 'auto',
            marginInline: 0,
          }
        : undefined
      : { width };
  const contextRemaining = Math.max(0, Math.min(100, contextUsage?.remainingPercent ?? 100));
  const contextRingRadius = 7;
  const contextRingCircumference = 2 * Math.PI * contextRingRadius;
  const runningPhase = taskProgress?.status === 'running' ? taskProgress.steps.find(step => !step.done)?.phase : undefined;
  const mediaRunning = !!activeJob?.recovery?.pendingNodeIds.length
    || (!!runningPhase && runningPhase !== 'draft' && runningPhase !== 'storyboard')
    || renderNodes.some(node =>
      ['video', 'generator', 'image', 'imageRepairAgent', 'audio'].includes(node.type)
      && isActiveWatchNode(node)
      && (node.running || /^(running|queued|pending|submitted|processing)$/i.test(String(node.runStatus))));
  const hasDraftToQueue = Boolean(input.trim() || attachments.length > 0);
  const showQueueAction = streaming && hasDraftToQueue;
  const isRightDockedPanel = !floating && !expanded;
  const panelEase = [0.22, 1, 0.36, 1] as const;

  return createPortal(
    <div
      className="canvas-agent-layer"
      onPointerDown={stopEvent}
      onPointerMove={stopEvent}
      onPointerUp={stopEvent}
      onPointerCancel={stopEvent}
      onMouseDown={stopEvent}
      onClick={stopEvent}
      onDoubleClick={stopEvent}
      onWheel={stopEvent}
      onKeyDownCapture={(event) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest('.canvas-agent-composer-input, textarea.canvas-agent-run-prompt, .canvas-agent-plan textarea')) return;
        stopEvent(event);
      }}
      onKeyUpCapture={stopEvent}
    >
      <AnimatePresence initial={false}>
        {open ? (
          <motion.aside
            ref={panelRef}
            key="panel"
            className={`canvas-agent-panel${expanded ? ' is-expanded' : ''}${floating ? ' is-floating' : ''}${fileDragOver ? ' is-file-drag-over' : ''}`}
            style={panelStyle}
            initial={isRightDockedPanel ? { opacity: 0, x: 88 } : { opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={isRightDockedPanel ? { opacity: 0, x: 88 } : { opacity: 0, scale: 0.97 }}
            transition={{ duration: 0.26, ease: panelEase }}
            aria-label="Canvas Agent"
            onDragEnter={(event) => {
              if (!isExternalFileDrag(event.dataTransfer)) return;
              event.preventDefault();
              event.stopPropagation();
              dragDepthRef.current += 1;
              setFileDragOver(true);
            }}
            onDragOver={(event) => {
              if (!isExternalFileDrag(event.dataTransfer)) return;
              event.preventDefault();
              event.stopPropagation();
              event.dataTransfer.dropEffect = 'copy';
              if (!fileDragOver) setFileDragOver(true);
              const root = composerRef.current;
              const field = fieldRef.current;
              if (root && field) {
                const range = resolveDropRangeInComposer(root, event.clientX, event.clientY);
                dropRangeRef.current = range ? range.cloneRange() : null;
                setDropCaret(range ? measureDropCaret(root, field, range) : null);
              }
            }}
            onDragLeave={(event) => {
              if (!isExternalFileDrag(event.dataTransfer)) return;
              event.preventDefault();
              event.stopPropagation();
              dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
              if (dragDepthRef.current === 0) {
                setFileDragOver(false);
                dropRangeRef.current = null;
                setDropCaret(null);
              }
            }}
            onDrop={(event) => {
              if (!isExternalFileDrag(event.dataTransfer)) return;
              event.preventDefault();
              event.stopPropagation();
              const root = composerRef.current;
              const finalRange = (root ? resolveDropRangeInComposer(root, event.clientX, event.clientY) : null)
                || dropRangeRef.current;
              dragDepthRef.current = 0;
              setFileDragOver(false);
              dropRangeRef.current = null;
              setDropCaret(null);
              const dropped = event.dataTransfer?.files?.length
                ? [...event.dataTransfer.files]
                : [...(event.dataTransfer?.items || [])]
                    .filter((item) => item.kind === 'file')
                    .map((item) => item.getAsFile())
                    .filter((file): file is File => Boolean(file));
              if (dropped.length) void importFilesIntoComposer(dropped, finalRange);
            }}
          >
            {!floating && !expanded ? (
              <div
                className="canvas-agent-resize is-dock-left"
                onPointerDown={(event) => beginResize(event, 'left')}
              />
            ) : floating || expanded ? (
              <>
                <div
                  className="canvas-agent-resize is-floating-right"
                  onPointerDown={(event) => beginResize(event, 'right')}
                />
                <div
                  className="canvas-agent-resize is-floating-bottom"
                  onPointerDown={(event) => beginResize(event, 'bottom')}
                />
                <div
                  className="canvas-agent-resize is-floating-corner"
                  onPointerDown={(event) => beginResize(event, 'corner')}
                />
              </>
            ) : null}
            <header className="canvas-agent-header" onPointerDown={beginPanelDrag}>
              {renaming ? (
                <input
                  className="canvas-agent-title-input"
                  value={title}
                  autoFocus
                  onChange={(event) => setTitle(event.target.value)}
                  onBlur={() => void persistTitle()}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Enter') void persistTitle();
                    else if (event.key === 'Escape') setRenaming(false);
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="canvas-agent-session"
                  data-agent-menu-trigger="history"
                  title={title ? `${title}（点击切换历史，双击重命名）` : '未命名对话（点击切换历史，双击重命名）'}
                  onClick={() => {
                    const nextMenu = menu === 'history' ? '' : 'history';
                    setArtifactsOpen(false);
                    setMenu(nextMenu);
                    if (nextMenu === 'history') {
                      const canvasId = activeCanvasId || getCanvasSnapshot().canvasId;
                      if (canvasId) {
                        void refreshConversations(canvasId).catch(() => { /* keep existing history visible */ });
                      }
                    }
                  }}
                  onDoubleClick={() => {
                    setMenu('');
                    setRenaming(true);
                  }}
                >
                  <span>{title || '未命名对话'}</span>
                  <ChevronDown strokeWidth={1.65} aria-hidden="true" />
                </button>
              )}
              {menu === 'history' ? (
                <div className="canvas-agent-menu canvas-agent-menu-history">
                  <div className="canvas-agent-history-head">
                    <span>历史对话</span>
                  </div>
                  <div className="canvas-agent-history-search-wrap">
                    <Search strokeWidth={1.65} aria-hidden="true" />
                    <input
                      className="canvas-agent-history-search"
                      value={historySearch}
                      onChange={(event) => setHistorySearch(event.target.value)}
                      placeholder="搜索历史对话"
                      aria-label="搜索历史对话"
                    />
                  </div>
                  <div className="canvas-agent-history-list">
                    {conversations
                      .filter((conversation) => !historySearch.trim() || conversation.title.toLowerCase().includes(historySearch.trim().toLowerCase()))
                      .map((conversation) => {
                        const isActive = conversation.id === conversationId;
                        const isEditing = renamingHistoryId === conversation.id;
                        return (
                          <div
                            key={conversation.id}
                            className={`canvas-agent-history-row${isActive ? ' is-active' : ''}${isEditing ? ' is-editing' : ''}`}
                          >
                            {isEditing ? (
                              <input
                                type="text"
                                className="canvas-agent-history-rename-input"
                                value={renamingHistoryDraft}
                                autoFocus
                                aria-label="重命名历史对话"
                                onFocus={(event) => event.currentTarget.select()}
                                onMouseDown={(event) => event.stopPropagation()}
                                onClick={(event) => event.stopPropagation()}
                                onChange={(event) => setRenamingHistoryDraft(event.target.value)}
                                onBlur={() => void commitHistoryRename(conversation.id)}
                                onKeyDown={(event) => {
                                  event.stopPropagation();
                                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                                    event.preventDefault();
                                    void commitHistoryRename(conversation.id);
                                  } else if (event.key === 'Escape') {
                                    event.preventDefault();
                                    cancelHistoryRename();
                                  }
                                }}
                              />
                            ) : (
                              <>
                                <button
                                  type="button"
                                  className="canvas-agent-history-select"
                                  onClick={() => {
                                    void showConversation(conversation.id);
                                    setMenu('');
                                  }}
                                >
                                  <span className="canvas-agent-history-title">{conversation.title || '未命名对话'}</span>
                                </button>
                                <div className="canvas-agent-history-meta">
                                  <small className="canvas-agent-history-date">
                                    {formatHistoryTime(conversation.updated_at)}
                                  </small>
                                  <div className="canvas-agent-history-actions">
                                    <button
                                      type="button"
                                      className="canvas-agent-history-action"
                                      aria-label={`重命名${conversation.title}`}
                                      title="重命名"
                                      onMouseDown={(event) => event.stopPropagation()}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        startHistoryRename(conversation.id, conversation.title);
                                      }}
                                    >
                                      <Pencil strokeWidth={1.65} aria-hidden="true" />
                                    </button>
                                    <button
                                      type="button"
                                      className="canvas-agent-history-action is-danger"
                                      aria-label={`删除${conversation.title}`}
                                      title="删除"
                                      onMouseDown={(event) => event.stopPropagation()}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        void removeConversation(conversation.id);
                                      }}
                                    >
                                      <Trash2 strokeWidth={1.65} aria-hidden="true" />
                                    </button>
                                  </div>
                                </div>
                              </>
                            )}
                          </div>
                        );
                      })}
                    {!conversations.some((conversation) => !historySearch.trim() || conversation.title.toLowerCase().includes(historySearch.trim().toLowerCase())) ? (
                      <p>{conversations.length ? '没有匹配的对话' : '还没有已保存的对话'}</p>
                    ) : null}
                  </div>
                </div>
              ) : null}
              <div className="canvas-agent-header-actions">
                <button
                  type="button"
                  aria-label="新对话"
                  title="新对话"
                  onClick={startNewConversation}
                >
                  <SquarePen strokeWidth={1.65} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={`canvas-agent-artifacts-icon${artifactsOpen ? ' is-active' : ''}`}
                  data-agent-menu-trigger="artifacts"
                  aria-label={`工作区文档${artifactFiles.length ? ` (${artifactFiles.length})` : ''}`}
                  title={`工作区文档${artifactFiles.length ? ` (${artifactFiles.length})` : ''}`}
                  onClick={() => {
                    setMenu('');
                    setArtifactsOpen((openState) => {
                      const next = !openState;
                      if (next) {
                        setArtifactPath((current) => current || artifactFiles[0]?.path || '');
                      }
                      return next;
                    });
                  }}
                >
                  <FileText strokeWidth={1.65} aria-hidden="true" />
                  {artifactFiles.length ? (
                    <span className="canvas-agent-artifacts-badge">{artifactFiles.length}</span>
                  ) : null}
                </button>
                <button
                  type="button"
                  className={expanded && !floating ? 'is-active' : undefined}
                  aria-label={expanded && !floating ? '停靠回右侧' : '展开居中浮窗'}
                  title={expanded && !floating ? '停靠回右侧' : '展开居中浮窗'}
                  onClick={() => {
                    if (floating) {
                      setMenu('');
                      setFloating(false);
                      setExpandedRect(null);
                      setExpanded(true);
                      return;
                    }
                    if (expanded) {
                      exitExpanded();
                      return;
                    }
                    setMenu('');
                    setExpandedRect(null);
                    setExpanded(true);
                  }}
                >
                  {expanded && !floating ? (
                    <Minimize2 strokeWidth={1.65} aria-hidden="true" />
                  ) : (
                    <Maximize2 strokeWidth={1.65} aria-hidden="true" />
                  )}
                </button>
                {deprecatedCount > 0 && (
                  <button
                    type="button"
                    className={menu === 'more' ? 'is-active' : undefined}
                    data-agent-menu-trigger="more"
                    aria-label="更多"
                    title="更多"
                    onClick={() => {
                      setArtifactsOpen(false);
                      setMenu((value) => (value === 'more' ? '' : 'more'));
                    }}
                  >
                    <MoreHorizontal strokeWidth={1.65} aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  aria-label="收起面板"
                  title="收起面板"
                  onClick={() => { setOpen(false); setMenu(''); }}
                >
                  <PanelRightClose strokeWidth={1.65} aria-hidden="true" />
                </button>
              </div>
              {deprecatedCount > 0 && menu === 'more' ? (
                <div className="canvas-agent-menu canvas-agent-menu-more">
                  <button
                    type="button"
                    className={hideDeprecated ? 'is-checked' : ''}
                    onClick={() => setHideDeprecatedNodes(!hideDeprecated)}
                  >
                    <span className="canvas-agent-menu-check">{hideDeprecated ? <Check aria-hidden="true" /> : null}</span>
                    隐藏已废弃节点（{deprecatedCount}）
                  </button>
                </div>
              ) : null}
            </header>

            <div ref={bodyRef} className="canvas-agent-body" onWheel={handleMessageWheel} onDragStart={(event) => {
              const image = (event.target as HTMLElement).closest?.('img');
              if (!image || event.dataTransfer.types.includes('application/x-canvas-agent-image')) return;
              beginAgentImageDrag(event as unknown as ReactDragEvent<HTMLImageElement>, image.getAttribute('src') || '', image.getAttribute('alt') || '');
            }} onScroll={() => {
              const el = bodyRef.current;
              if (!el) return;
              const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
              const movingDown = el.scrollTop > lastScrollTopRef.current;
              lastScrollTopRef.current = el.scrollTop;
              if (distance > 120 && !movingDown) {
                autoFollowRef.current = false;
                setShowScrollDown(true);
              } else if (distance <= 40 && (movingDown || distance <= 0)) {
                autoFollowRef.current = true;
                setShowScrollDown(false);
              }
            }}>
              {agentActivity?.status === 'running'
                && !activityExpired
                && activeCanvasId
                && agentActivity.canvasId === activeCanvasId
                && agentActivity.conversationId
                && agentActivity.conversationId !== conversationId ? (
                  <div className="canvas-agent-collab-banner" role="status" aria-live="polite">
                    <Loader2 className="canvas-agent-collab-spinner" aria-hidden="true" />
                    <span>
                      另一会话正在当前画布执行操作
                      {agentActivity.summary ? `：${agentActivity.summary}` : '…'}
                    </span>
                  </div>
                ) : null}
              {!messages.length ? (
                <motion.div
                  className="canvas-agent-empty"
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={spring}
                >
                  <Sparkles aria-hidden="true" />
                  <h3>探索创作方向</h3>
                  <p>描述镜头、节奏或工作流。建/连/改按「执行模式」落板；运行一律等审批卡。</p>
                </motion.div>
              ) : null}
              {anchorHistory.length ? (
                <details className="canvas-agent-changelog">
                  <summary>锚点变更记录 · {anchorHistory.length}</summary>
                  <ol>
                    {[...anchorHistory].reverse().map((entry, index) => (
                      <li key={`${entry.at}-${index}`}>
                        <span>{entry.role === 'opponent' ? '对手' : entry.role === 'scene' ? '场景' : '主角'}</span>
                        <span>
                          {entry.from.split(':').pop()?.slice(0, 8)}
                          {' → '}
                          {entry.to.split(':').pop()?.slice(0, 8)}
                        </span>
                        <time>{formatTurnTime(entry.at)}</time>
                      </li>
                    ))}
                  </ol>
                </details>
              ) : null}
              {(() => {
                const latestAssistantId = [...messages].reverse().find(m => m.role === 'assistant')?.id;
                const imageResults = generatedImageResults(messages, renderSnapshot.canvasId === activeCanvasId ? renderNodes : []);
                const renderPart = (message: ChatTurn, showActions: boolean) => {
                  const declined = message.asks?.some(card => card.mode === 'approve_run_node'
                    && askAnswers[`${message.id}:${card.id}`]?.selected[0] === '拒绝');
                  const generated = !declined && imageResults.get(message.id);
                  const isLatestAssistant = message.role === 'assistant' && message.id === latestAssistantId;
                  const isActiveStreamingMessage = Boolean(streaming && isLatestAssistant);
                  const blocks = executionBlocks(message);
                  const firstGroup = blocks.findIndex((block) => block.type === 'tools');
                  const waiting = isActiveStreamingMessage && !message.asks?.length && !message.content.trim()
                    && !message.toolLogs?.some((log) => log.state === 'running');
                  return (
                <div key={message.id} className="canvas-agent-message-part">
                  {message.role === 'assistant' ? (() => {
                    const own = proposals.filter((item) => item.messageId === message.id);
                    const cards = message.asks?.filter((card) => card.mode !== 'approve_run_node') || [];
                    const answered = cards.length > 0
                      && cards.every((card) => Boolean(askAnswers[`${message.id}:${card.id}`]));
                    const steps = [
                      ...(message.thinking ? [{ label: '思考', state: 'done' as const }] : []),
                      ...(message.content ? [{ label: '分析', state: 'done' as const }] : []),
                      ...(cards.length
                        ? [{ label: answered ? '提问完成' : '提问中', state: answered ? 'done' as const : 'active' as const }]
                        : []),
                      ...own.map((item) => proposalTimelineStep(item.status, item.actions.length)),
                    ];
                    return <TurnTimeline steps={steps} />;
                  })() : null}
                  {message.role === 'assistant' && promptIndexes[message.id] ? (
                    <details className="canvas-agent-prompt-index">
                      <summary>提示词结构 · {promptIndexes[message.id].promptChars} 字</summary>
                      <div className="canvas-agent-prompt-index-meta">
                        {[
                          promptIndexes[message.id].ratio,
                          promptIndexes[message.id].resolution,
                          promptIndexes[message.id].duration,
                          promptIndexes[message.id].model,
                        ].filter(Boolean).join(' · ')}
                      </div>
                      <table>
                        <thead>
                          <tr><th>层</th><th>占比</th><th>字数</th></tr>
                        </thead>
                        <tbody>
                          {promptIndexes[message.id].sections.map((section) => (
                            <tr key={section.label}>
                              <td>{section.label}</td>
                              <td>{section.percent}%</td>
                              <td>{section.chars}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </details>
                  ) : null}
                  {message.role === 'assistant' && (() => {
                    const cards = savedArtifactCards(message.toolLogs || []);
                    if (!cards.length) return null;
                    return (
                      <div className="canvas-agent-inline-artifacts">
                        <div className="canvas-agent-inline-artifacts-title">创作文本已保存</div>
                        {cards.map((card) => (
                          <button
                            key={card.path}
                            type="button"
                            className="canvas-agent-inline-artifact"
                            onClick={() => { setArtifactPath(card.path); setArtifactsOpen(true); }}
                          >
                            <FileText aria-hidden="true" />
                            <span>{card.label}</span>
                            {card.chars ? <small>{card.chars} 字</small> : null}
                          </button>
                        ))}
                      </div>
                    );
                  })()}
                  {message.role === 'user' ? (
                    <p>{message.content ? <UserMessageBody content={message.content} skillLabel={message.skillLabel} onLocateNode={locateNodeOnCanvas} snapshot={renderSnapshot} /> : null}</p>
                  ) : (
                    <>
                      {firstGroup < 0 && message.thinking ? (
                        <ThinkingFold text={message.thinking} isStreaming={waiting && !blocks.length}>
                          <AssistantMarkdown text={replaceNodeTokens(message.thinking, renderNodes)} {...assistantLinks} />
                        </ThinkingFold>
                      ) : null}
                      {blocks.map((block, index) => {
                        if (block.type === 'text') return (
                          <AssistantMarkdown key={`lead-${index}`} text={replaceNodeTokens(block.text, renderNodes)} {...assistantLinks} />
                        );
                        const thinking = index === firstGroup ? message.thinking : '';
                        return (
                          <ThinkingFold key={`round-${block.round}`} text={thinking || ''}
                            isStreaming={isActiveStreamingMessage && !message.asks?.length && index === blocks.length - 1}
                            steps={block.toolLogs} onLocateNode={locateNodeOnCanvas}>
                            {thinking ? <AssistantMarkdown text={replaceNodeTokens(thinking, renderNodes)} {...assistantLinks} /> : null}
                          </ThinkingFold>
                        );
                      })}
                      {message.content ? (
                        <AssistantMarkdown text={replaceNodeTokens(message.content, renderNodes)} {...assistantLinks}
                          delivery={message.versions?.length ? { versions: message.versions, nodes: renderNodes } : undefined} />
                      ) : null}
                      {waiting && (blocks.length > 0 || !message.thinking) ? (
                        <div className="canvas-agent-live-status" role="status" aria-live="polite">
                          <SparkleGlyph />
                          <span className="canvas-agent-live-status-text canvas-agent-shimmer-text">
                            {blocks.length ? '正在思考下一步…' : '正在分析上下文…'}
                          </span>
                        </div>
                      ) : null}
                    </>
                  )}
                  {message.asks?.length ? (() => {
                    const cards = message.asks || [];
                    if (cards[0]?.mode === 'plan') {
                      const result = askAnswers[`${message.id}:${cards[0].id}`];
                      return result ? (
                        <details className="canvas-agent-plan-history" open>
                          <summary>执行计划 · {result.selected[0]}</summary>
                          <div className="canvas-agent-plan-body">
                            <AssistantMarkdown text={cards[0].context || ''} {...assistantLinks} />
                          </div>
                          {result.input && <p className="canvas-agent-plan-result">修改意见：{result.input}</p>}
                        </details>
                      ) : null;
                    }
                    const pending = cards.some((card) => !askAnswers[`${message.id}:${card.id}`]);
                    const approval = cards.some((card) => card.mode === 'approve_run_node');
                    const answeredCards = cards.filter((card) => askAnswers[`${message.id}:${card.id}`]);
                    const outcome = approvalOutcomeLabel(answeredCards
                      .filter(card => card.mode === 'approve_run_node')
                      .flatMap(card => askAnswers[`${message.id}:${card.id}`].selected));
                    return (
                      <>
                        <p className={`canvas-agent-turn-kicker${pending ? ' is-asking' : ''}`}>
                          {pending ? (approval ? APPROVAL_WAITING_LABEL : '询问中') : (approval ? outcome : '已询问')}
                        </p>
                        {!pending && answeredCards.length ? (
                          <details className="canvas-agent-ask-summary">
                            <summary>{approval ? '查看审批记录' : '查看已选结果'}</summary>
                            {answeredCards.map((card) => {
                              const answer = askAnswers[`${message.id}:${card.id}`];
                              return (
                                <div key={card.id}>
                                  <span>{card.question}</span>
                                  <strong>{answer?.skipped ? '已跳过' : [...(answer?.selected || []), answer?.input, ...(answer?.uploads || []).map(n => n.title)].filter(Boolean).join('、') || '已忽略'}</strong>
                                </div>
                              );
                            })}
                          </details>
                        ) : null}
                      </>
                    );
                  })() : null}
                  {proposals.filter((item) => item.messageId === message.id && item.effectedNodes?.length).map((item) => (
                    <EffectLabels key={item.id} nodes={item.effectedNodes || []} />
                  ))}
                  {generated && <GeneratedImageStrip batch={generated} onLocateNode={locateNodeOnCanvas} />}
                  {showActions ? (
                    <div className="canvas-agent-message-tools">
                      <button
                        type="button"
                        aria-label="复制"
                        onClick={() => void navigator.clipboard.writeText(message.content)}
                      >
                        <Copy aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="有帮助"
                        className={message.reaction === 'up' ? 'is-active' : ''}
                        onClick={() =>
                          setMessages((items) =>
                            items.map((item) =>
                              item.id === message.id
                                ? { ...item, reaction: item.reaction === 'up' ? undefined : 'up' }
                                : item,
                            ),
                          )
                        }
                      >
                        <ThumbsUp aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="没帮助"
                        className={message.reaction === 'down' ? 'is-active' : ''}
                        onClick={() =>
                          setMessages((items) =>
                            items.map((item) =>
                              item.id === message.id
                                ? { ...item, reaction: item.reaction === 'down' ? undefined : 'down' }
                                : item,
                            ),
                          )
                        }
                      >
                        <ThumbsDown aria-hidden="true" />
                      </button>
                      <button type="button" aria-label="重试" onClick={() => retryFrom(message.id)}>
                        <RotateCcw aria-hidden="true" />
                      </button>
                    </div>
                  ) : null}
                </div>
                  );
                };
                const history = proposalRows.filter(({ proposal }) => proposalDisplayTier(proposal.status) === 2);
                const pastFailures = proposalRows.filter(row => row.archived);
                return buildDisplayTurns(messages).map(({ head, parts }) => {
                  const actionId = primaryActionPartId(parts);
                  const owns = (id?: string) => parts.some(part => part.id === id);
                  const historyRows = history.filter(({ proposal }) => owns(proposal.messageId));
                  return (
                    <Fragment key={head.id}>
                      <MessageBubble role={head.role} time={formatTurnTime(head.createdAt)}>
                        {parts.map(part => renderPart(part, part.id === actionId))}
                      </MessageBubble>
                      {pastFailures.filter(row => owns(row.proposal.messageId)).map(({ proposal, openKey, open }) => (
                        <ProposalPreviewCard key={proposal.id} proposal={proposal} open={open}
                          onToggle={() => setProposalOpen(current => ({ ...current, [openKey]: !open }))}
                          onApply={requestProposalApply} onDiscard={discardProposal} onLocateNode={locateNodeOnCanvas} />
                      ))}
                      {historyRows.length ? (
                        <details className="canvas-agent-proposal-history">
                          <summary>操作记录 · {historyRows.length} 项</summary>
                          <ul>
                            {historyRows.map(({ proposal }) => (
                              <li key={proposal.id}>
                                <span className="canvas-agent-proposal-history-status">
                                  {proposal.status === 'applied' ? '已应用'
                                    : proposal.status === 'expired' ? '已过期'
                                      : proposal.reason === '已手动运行' ? proposal.reason
                                        : proposal.status === 'discarded' ? '已丢弃' : '失败'}
                                </span>
                                <span className="canvas-agent-proposal-history-summary">
                                  {proposal.summary || proposal.title}
                                </span>
                                {proposal.status === 'applied' || proposal.status === 'partial' ? (
                                  <button type="button" onClick={() => void requestRollback(proposal)}>撤销</button>
                                ) : null}
                                <time>{proposalTimeLabel(proposal.createdAt)}</time>
                              </li>
                            ))}
                          </ul>
                        </details>
                      ) : null}
                      {progressCards.filter(card => owns(card.messageId)).map(({ messageId, progress }) => (
                        <TaskProgressCard key={messageId + ':' + progressCardKey(progress)} progress={progress} running={progress === taskProgress && progressRunning} />
                      ))}
                    </Fragment>
                  );
                });
              })()}
              {(() => {
                // 只有「还在进行/待处理」的提案展开成卡；已应用/已过期收进一条操作记录，
                // 同一批节点的重复待批运行只保留最新一张。
                const activeRows = proposalRows.filter(({ proposal, archived }) => proposalDisplayTier(proposal.status) < 2
                  && !(archived && messages.some(m => m.id === proposal.messageId)));
                const seenRunSignatures = new Set<string>();
                const visibleActiveRows = activeRows.filter(({ proposal }) => {
                  if (hideRunProposal(proposal, approvals, lastIdMapRef.current)) return false;
                  const runIds = proposal.actions
                    .filter((action) => action.type === 'execute_node_skill')
                    .map((action) => String(action.nodeId || ''));
                  const onlyRun = runIds.length > 0 && runIds.length === proposal.actions.length;
                  if (!onlyRun || proposal.status !== 'pending') return true;
                  const signature = runBatchSignature(runIds, lastIdMapRef.current);
                  if (seenRunSignatures.has(signature)) return false;
                  seenRunSignatures.add(signature);
                  return true;
                });
                return (
                  <>
                    {visibleActiveRows.map(({ proposal, open, openKey, archived }) => {
                let clampLines: string[] = [];
                try {
                  clampLines = referenceClampLabels(
                    proposal.actions,
                    renderSnapshot.nodes,
                    CANVAS_GENERATOR_TYPES,
                    proposal.userMessage,
                    renderSnapshot.connections,
                    conversationId,
                    citedNodesRef.current,
                  );
                } catch {
                  clampLines = [];
                }
                const touchedIds = proposal.actions.flatMap((action) => {
                  if (action.type === 'execute_node_skill' || action.type === 'update_node_params') return [action.nodeId];
                  if (action.type === 'connect_nodes') return [action.sourceNodeId, action.targetNodeId];
                  return [];
                });
                return (
                  <Fragment key={proposal.id}>
                    <ProposalPreviewCard
                      proposal={proposal}
                      open={open}
                      clampLines={clampLines}
                      nodeLabels={nodeLabelsFor(touchedIds)}
                      canRetry={!archived && proposal.status === 'exec_failed'
                        && retryRunActions(proposal, renderNodes, lastIdMapRef.current).length > 0}
                      canContinue={Boolean(jobIdOfProposal(proposal))}
                      onContinue={() => continueJob(proposal)}
                      canRollback={proposal.status === 'applied' || proposal.status === 'partial'}
                      rollbackConfirm={rollbackConfirmId === proposal.id}
                      onRollback={() => void requestRollback(proposal)}
                      onToggle={() => setProposalOpen((current) => ({ ...current, [openKey]: !open }))}
                      onApply={requestProposalApply}
                      onDiscard={discardProposal}
                      onLocateNode={locateNodeOnCanvas}
                    />
                  </Fragment>
                );
              })}
                  </>
                );
              })()}
              {impactChoice?.length ? (
                <section className="canvas-agent-impact" aria-label="下游处理">
                  <h4>下游已有成片</h4>
                  <p>上游变了。这些节点不会自动重跑，请选择怎么处理。</p>
                  {impactChoice.map((choice) => (
                    <div key={choice.nodeId}>
                      <span>{choice.label}</span>
                      <small title={choice.nodeId}>{choice.failed ? '已废弃' : ''}</small>
                    </div>
                  ))}
                  <div className="canvas-agent-proposal-buttons">
                    <button type="button" onClick={() => queueImpact('redo')}>原节点重做</button>
                    <button type="button" onClick={() => queueImpact('replace')}>新建替换</button>
                  </div>
                  <button type="button" className="canvas-agent-impact-skip" onClick={() => setImpactChoice(null)}>
                    先不动
                  </button>
                </section>
              ) : null}
              {error ? <div className="canvas-agent-error">{error}</div> : null}
              {notice ? <div className="canvas-agent-notice" role="status">{notice}</div> : null}
              {activeJob && !jobNoticeHidden && !streaming ? (() => {
                const beat = activeJob.heartbeat_at || activeJob.updated_at || 0;
                const alive = Date.now() - beat < 90_000;
                // job 只是执行壳，提案才是「有没有卡在等」的真源。
                const pendingProposal = proposals.some((item) => item.status === 'pending');
                const jobWaiting = activeJob.status === 'waiting_approval';
                if (jobWaiting && !pendingProposal) return null;
                const waiting = jobWaiting && pendingProposal;
                if (waiting && hasRunApproval) return null;
                const executing = activeJob.status === 'executing';
                const interrupted = !executing && !waiting && !alive;
                const runIds = Array.isArray(activeJob.result?.runNodeIds)
                  ? (activeJob.result?.runNodeIds as unknown[]).map(String).filter(Boolean)
                  : [];
                const remaining = executing && activeJob.recovery
                  ? remainingRunNodes(runIds, activeJob.observations, activeJob.recovery) : [];
                const resumable = remaining.length > 0;
                return (
                  <div className={`canvas-agent-job ${waiting ? 'is-waiting' : resumable || interrupted ? 'is-interrupted' : 'is-running'}`}>
                    <span>
                      {waiting
                        ? '上一轮的提案还在等你确认。'
                        : resumable
                          ? `上次还有 ${remaining.length} 个节点未提交，已受理的任务不会重发。`
                          : executing && activeJob.recovery?.pendingNodeIds.length
                            ? '已提交的任务正在生成，等待结果。'
                          : interrupted
                            ? '上一轮已经中断（很久没有心跳了）。'
                            : '这一轮还在进行中，可能开在另一个标签页。'}
                    </span>
                    {resumable ? (
                      <button type="button" onClick={() => void resumeJobRun(activeJob, remaining)}>
                        继续执行
                      </button>
                    ) : interrupted ? (
                      <button
                        type="button"
                        onClick={() => {
                          const lastAssistant = [...messages].reverse().find((item) => item.role === 'assistant');
                          if (lastAssistant) retryFrom(lastAssistant.id);
                        }}
                      >
                        重试上一轮
                      </button>
                    ) : null}
                    <button type="button" aria-label="忽略" onClick={() => setJobNoticeHidden(true)}>
                      <X aria-hidden="true" />
                    </button>
                  </div>
                );
              })() : null}
            </div>

            <footer className="canvas-agent-dock">
              {mentionItems.length ? (
                <div className="canvas-agent-mentions" role="listbox" aria-label="引用节点或模型">
                  {mentionNodes.length ? (
                    <section>
                      <h5>节点</h5>
                      {mentionNodes.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => addMention(item)}
                        >
                          <span className="canvas-agent-mention-thumb">
                            {item.media === 'video' && item.preview ? (
                              <video src={item.preview} muted playsInline preload="metadata" />
                            ) : item.thumb || item.preview ? (
                              <img
                                src={item.thumb || item.preview}
                                alt=""
                                onError={(event) => {
                                  const image = event.currentTarget;
                                  if (image.dataset.fallback || !item.preview) return;
                                  image.dataset.fallback = '1';
                                  image.src = item.preview;
                                }}
                              />
                            ) : item.media === 'video' ? <Film aria-hidden="true" /> : <ImageIcon aria-hidden="true" />}
                          </span>
                          <span>{item.label}</span>
                          {item.lifecycle === 'discarded' ? <small>已废弃</small> : null}
                        </button>
                      ))}
                    </section>
                  ) : null}
                  {mentionModels.length ? (
                    <section>
                      <h5>模型</h5>
                      {mentionModels.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => addMention(item)}
                        >
                          <span className="canvas-agent-mention-thumb is-model">
                            {item.group === '视频' ? <Film aria-hidden="true" /> : <ImageIcon aria-hidden="true" />}
                          </span>
                          <span>{item.label}</span>
                          <small>{item.group}</small>
                        </button>
                      ))}
                    </section>
                  ) : null}
                </div>
              ) : null}
              <button
                type="button"
                className={`canvas-agent-scroll-down${showScrollDown ? ' is-visible' : ''}`}
                aria-label="回到底部"
                title="回到底部"
                onClick={() => {
                  autoFollowRef.current = true;
                  setShowScrollDown(false);
                  bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight,
                    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
                }}
              >
                ↓
              </button>
              {queuedMessages.length ? (
                <div className="canvas-agent-queue" aria-label="待发送消息队列">
                  <button
                    type="button"
                    className="canvas-agent-queue-head"
                    aria-expanded={queueOpen}
                    onClick={() => setQueueOpen((value) => !value)}
                  >
                    <span>{queuedMessages.length} 条待发送</span>
                    <ChevronUp
                      className={`canvas-agent-queue-chevron${queueOpen ? '' : ' is-collapsed'}`}
                      aria-hidden="true"
                    />
                  </button>
                  {queueOpen ? (
                    <div className="canvas-agent-queue-list">
                      {queuedMessages.map((item) => {
                        const displayText = item.text ? replaceNodeTokens(item.text, renderNodes) : '';
                        const summary = displayText
                          ? (item.attachments.length ? `${displayText} · ${item.attachments.length} 个附件` : displayText)
                          : `${item.attachments.length} 个附件`;
                        return (
                          <div key={item.id} className="canvas-agent-queue-item">
                            <span className="canvas-agent-queue-prefix" aria-hidden="true">↳</span>
                            <span className="canvas-agent-queue-text" title={summary}>{summary}</span>
                            <span className="canvas-agent-queue-actions">
                              <button
                                type="button"
                                disabled={sendingQueueIdRef.current === item.id}
                                aria-label="立即发送"
                                title="立即发送"
                                onClick={() => sendQueuedNow(item.id)}
                              >
                                <ArrowUp aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                disabled={sendingQueueIdRef.current === item.id}
                                aria-label="删除此条待发送"
                                title="删除"
                                onClick={() => removeQueuedMessage(item.id)}
                              >
                                <Trash2 aria-hidden="true" />
                              </button>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              ) : null}
              <div className="canvas-agent-dock-stack" ref={dockStackRef}>
              {plan ? (
                <div className="canvas-agent-ask-dock canvas-agent-plan" onWheel={handleMessageWheel}>
                  <AskCardView key={plan.id} card={plan} onSubmit={answer => submitAsks(questionId, [answer])} />
                </div>
              ) : questions.length ? (
                <div className="canvas-agent-ask-dock" onWheel={handleMessageWheel}>
                  <AskPager key={questionId} cards={questions} onUpload={importMediaFilesForAgent} onSubmit={(answers) => submitAsks(questionId, answers)} />
                </div>
              ) : null}
              {approvalBatch ? (
                <div className="canvas-agent-ask-dock canvas-agent-run-approval" onWheel={handleMessageWheel}>
                  <div className="canvas-agent-ask-dock-head">
                    <span>运行审批待确认 · {nodeCount} 个节点{saveState === 'conflict' ? ' · 请先解决画布冲突' : saveState === 'error' ? ' · 请先保存画布' : ''}</span>
                    <button
                      type="button"
                      aria-expanded={!approvalCollapsed}
                      onClick={() => setCollapsedApprovalId(approvalCollapsed ? '' : approvalId)}
                    >
                      {approvalCollapsed ? <>展开 <ChevronDown /></> : <>收起 <ChevronUp /></>}
                    </button>
                  </div>
                  <fieldset disabled={approvalBusy} inert={approvalCollapsed}>
                    {approvals.map((card) => (
                      <AskCardView
                        key={`${approvalId}:${card.id}`}
                        card={card}
                        previews={previews}
                        nodeLabels={approvalLabels}
                        prices={pricing?.key === pricingKey ? pricing.table : undefined}
                        onLocateNode={id => locateCanvasNode(id, true)}
                        onEdit={(id, key, value) => editRunParameter(card, id, key, value)}
                        saving={canQueueApproval}
                        allowApprove={!canQueueApproval || card === editingCard}
                        onSubmit={(answer, selectedIds) => {
                          if (canQueueApproval) {
                            if (card !== editingCard || answer.selected[0] !== '批准' || answer.skipped) return;
                            const live = getCanvasSnapshot();
                            if (live.canvasId !== savingEdit.canvasId ||
                                !approvedSubset(savingEdit.expected, live, card.node_keys || [], selectedIds).length) {
                              setNotice('审批内容与本次修改不一致，请核对画布。');
                              return;
                            }
                            setSavingEdit(current => current === savingEdit ? { ...current, request: { answer, selectedIds } } : current);
                          } else if (localId) answerLocalRun(localId, answer, selectedIds);
                          else submitAsk(approvalId, answer, selectedIds);
                        }}
                      />
                    ))}
                  </fieldset>
                </div>
              ) : null}
              {/* 卡片临时占用输入区时保留原 DOM，避免丢失未发送的草稿和批注绑定。 */}
              <div className="canvas-agent-composer" hidden={!showComposer} inert={!showComposer}>
                {playbookId ? (() => {
                  const currentTitle = conversations.find((item) => item.id === conversationId)?.title || '';
                  const skillName = agentPlaybooks.find((item) => item.id === playbookId)?.title || playbookId;
                  const mismatch = (currentTitle.includes('开场') && playbookId === 'canvas-combat-fx')
                    || ((currentTitle.includes('打斗') || currentTitle.includes('战斗')) && playbookId === 'canvas-opening-animation');
                  return mismatch
                    ? <small className="canvas-agent-skill-mismatch">当前技能：{skillName}（标题写的是{currentTitle}）</small>
                    : null;
                })() : null}
                {(preferredModel || attachments.length) ? (
                  <div className="canvas-agent-composer-chips">
                    {preferredModel ? (
                      <span className="canvas-agent-chip is-model">
                        <Box aria-hidden="true" />
                        {preferredModel}
                        <button type="button" aria-label="移除模型偏好" onClick={() => setPreferredModel('')}><X aria-hidden="true" /></button>
                      </span>
                    ) : null}
                    {attachments.map((file) => (
                      <span className="canvas-agent-chip is-attachment" key={file.id}>
                        {file.media === 'image' ? (
                          <img
                            src={file.url}
                            alt=""
                            draggable
                            onDragStart={(event) => beginAgentImageDrag(event, file.url, file.name)}
                          />
                        ) : <Film aria-hidden="true" />}
                        {file.name}
                        <button
                          type="button"
                          aria-label={`移除 ${file.name}`}
                          onClick={() => {
                            if (!queuedMessagesRef.current.some(item => item.attachments.some(a => a.id === file.id))) {
                              revokeAttachmentUrls([file]);
                            }
                            setAttachments((items) => items.filter((item) => item.id !== file.id));
                          }}
                        >
                          <X aria-hidden="true" />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : null}
                {frameBindings.map(({ annotation, context }) => (
                  <small key={annotation.dataset.mentionId} className="canvas-agent-skill-chip">
                    {context.timecode} · ≈第{context.sourceFrame}帧
                  </small>
                ))}
                <div ref={fieldRef} className="canvas-agent-field"
                  onPointerDown={event => {
                    if (event.button !== 0 || !event.isPrimary
                      || (event.target as Element).closest('.canvas-agent-mention-pill')) return;
                    if (promoteSelection()) event.preventDefault();
                  }}>
                  {dropCaret ? (
                    <span
                      className="canvas-agent-drop-caret"
                      style={{ left: `${dropCaret.x}px`, top: `${dropCaret.y}px`, height: `${dropCaret.height}px` }}
                      aria-hidden="true"
                    />
                  ) : null}
                  <div
                    ref={composerRef}
                    className={`canvas-agent-composer-input${input.trim() ? '' : ' is-empty'}`}
                    contentEditable
                    role="textbox"
                    aria-multiline="true"
                    spellCheck={false}
                    data-placeholder={composerPlaceholder(streaming, mediaRunning)}
                    suppressContentEditableWarning
                    onFocus={() => {
                      setComposerFocused(true);
                      if (tabFocusRef.current) {
                        tabFocusRef.current = false;
                        promoteSelection();
                      }
                    }}
                    onBlur={() => setComposerFocused(false)}
                    onClick={(event) => {
                      const pill = (event.target as HTMLElement).closest?.('.canvas-agent-mention-pill[data-mention-kind="node"]') as HTMLElement | null;
                      if (!pill) return;
                      event.preventDefault();
                      event.stopPropagation();
                      locateNodeOnCanvas(pill.dataset.mentionId || '');
                    }}
                    onInput={event => {
                      if ((event.nativeEvent as InputEvent).inputType?.startsWith('delete')) consumeSelection();
                      syncComposer();
                    }}
                    onScroll={() => {
                      document.querySelectorAll('.canvas-agent-mention-preview.is-open').forEach((node) => {
                        node.classList.remove('is-open');
                      });
                    }}
                    onPaste={(event) => {
                      const directFiles = event.clipboardData?.files?.length
                        ? [...event.clipboardData.files]
                        : [];
                      const itemFiles = directFiles.length
                        ? directFiles
                        : [...(event.clipboardData?.items || [])]
                            .filter((item) => item.kind === 'file')
                            .map((item) => item.getAsFile())
                            .filter((file): file is File => Boolean(file));
                      if (itemFiles.length) {
                        event.preventDefault();
                        event.stopPropagation();
                        void importFilesIntoComposer(itemFiles);
                        return;
                      }
                      event.preventDefault();
                      const text = event.clipboardData.getData('text/plain');
                      const sel = window.getSelection();
                      if (!sel || !sel.rangeCount) return;
                      const range = sel.getRangeAt(0);
                      range.deleteContents();
                      const node = document.createTextNode(text);
                      range.insertNode(node);
                      placeCaretAfter(node);
                      syncComposer();
                    }}
                    onCompositionStart={() => { isComposingRef.current = true; }}
                    onCompositionEnd={() => { isComposingRef.current = false; }}
                    onBeforeInput={(event) => {
                      const native = event.nativeEvent as InputEvent;
                      if ((native.inputType === 'insertParagraph' || native.inputType === 'insertLineBreak')
                        && !isComposingRef.current
                        && !shiftEnterRef.current) {
                        event.preventDefault();
                      }
                    }}
                    onKeyDownCapture={(event) => {
                      event.stopPropagation();
                      if (
                        composerRef.current
                        && event.key.length === 1
                        && !event.metaKey
                        && !event.ctrlKey
                        && !event.altKey
                      ) keepCaretAfterSkill(composerRef.current);
                      if (event.key === 'Backspace' && composerRef.current && playbookId) {
                        const root = composerRef.current;
                        const chip = root.querySelector(':scope > [data-skill-chip]');
                        const selection = window.getSelection();
                        if (chip && selection?.isCollapsed && selection.rangeCount) {
                          const range = selection.getRangeAt(0);
                          if (root.contains(range.startContainer)) {
                            const before = range.cloneRange();
                            before.setStart(root, 0);
                            const beforeText = before.toString()
                              .replace(String(chip.textContent || ''), '')
                              .replace(/\u200b/g, '')
                              .trim();
                            if (!beforeText) {
                              event.preventDefault();
                              chip.remove();
                              setPlaybookId('');
                              syncComposer();
                              return;
                            }
                          }
                        }
                      }
                      if (event.key === 'Backspace' && composerRef.current && removeMentionBeforeCaret(composerRef.current)) {
                        event.preventDefault();
                        consumeSelection();
                        syncComposer();
                        return;
                      }
                      if (event.key === 'Backspace' && playbookId && !input.trim()) {
                        event.preventDefault();
                        setPlaybookId('');
                        return;
                      }
                      if (event.key === 'Escape' && mentionQuery !== null) {
                        event.preventDefault();
                        setMentionQuery(null);
                        return;
                      }
                      if (event.key === 'Enter' || event.code === 'Enter' || event.code === 'NumpadEnter') {
                        if (isComposingRef.current) return;
                        if (event.shiftKey) {
                          shiftEnterRef.current = true;
                          requestAnimationFrame(() => { shiftEnterRef.current = false; });
                          return;
                        }
                        event.preventDefault();
                        event.stopPropagation();
                        if (mentionQuery !== null || mentionItems.length) {
                          if (mentionItems.length) addMention(mentionItems[0]);
                          return;
                        }
                        if (event.ctrlKey || event.metaKey || event.altKey) return;
                        if (streaming) {
                          if (input.trim() || attachments.length > 0) enqueueComposerMessage();
                          return;
                        }
                        if (!input.trim() && !playbookId && attachments.length === 0) return;
                        sendMessage();
                        return;
                      }
                    }}
                  />
                  {ghost && (
                    <div className="canvas-agent-selection-preview" aria-hidden="true">
                      <span className="canvas-agent-ghost" key={ghost.id} data-mention-group={ghost.isGroup}>
                        {ghost.isGroup ? null : ghost.media === 'image' && (ghost.thumb || ghost.preview)
                          ? <img src={ghost.thumb || ghost.preview} alt="" onError={event => {
                              const image = event.currentTarget;
                              if (!image.dataset.fallback && ghost.preview && ghost.thumb) {
                                image.dataset.fallback = '1';
                                image.src = ghost.preview;
                              } else image.hidden = true;
                            }} />
                          : ghost.type === 'video' ? <Film /> : ghost.type === 'audio' ? <Mic />
                            : ghost.type === 'image' || ghost.type === 'generator' ? <ImageIcon /> : <FileText />}
                        <span>{ghost.label}</span>
                      </span>
                    </div>
                  )}
                </div>
                <div className="canvas-agent-composer-bar">
                  <button
                    type="button"
                    aria-label="添加素材"
                    title="添加素材"
                    onClick={() => setMenu((value) => (value === 'plus' ? '' : 'plus'))}
                  >
                    <Plus aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label="选择模型"
                    title="选择模型"
                    onClick={() => setMenu((value) => (value === 'models' ? '' : 'models'))}
                  >
                    <Box aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label="选择 Skill"
                    title="选择 Skill"
                    onClick={() => setMenu((value) => (value === 'skillPicker' ? '' : 'skillPicker'))}
                  >
                    <BookOpen aria-hidden="true" />
                    <Star className="canvas-agent-skill-star" aria-hidden="true" />
                  </button>
                  <DgSelect
                    className="canvas-agent-agent-model"
                    aria-label="Agent 模型"
                    title={agentModel === 'auto' ? '根据任务智能匹配模型' : 'Agent 模型'}
                    value={agentModel}
                    options={AGENT_MODEL_OPTIONS}
                    onChange={(value) => setAgentModel(writeStoredAgentModel(value))}
                  />
                  <button
                    type="button"
                    aria-label="生成审批模式"
                    title="生成审批模式"
                    className={approvalMode === 'auto' ? 'is-approval-auto' : ''}
                    onClick={() => setMenu((value) => (value === 'approval' ? '' : 'approval'))}
                  >
                    {approvalMode === 'auto' ? <RefreshCw aria-hidden="true" /> : <Hand aria-hidden="true" />}
                  </button>
                  <input
                    ref={attachmentInputRef}
                    type="file"
                    accept="image/*,video/*"
                    multiple
                    hidden
                    onChange={(event) => {
                      const files = event.target.files ? [...event.target.files] : [];
                      event.target.value = '';
                      if (files.length) void importFilesIntoComposer(files);
                    }}
                  />
                  <input
                    ref={scriptInputRef}
                    type="file"
                    accept=".txt,.md,.docx,.pdf"
                    multiple
                    title="支持 .txt / .md / .docx / .pdf"
                    hidden
                    onChange={(event) => {
                      const files = event.target.files ? [...event.target.files] : [];
                      event.target.value = '';
                      if (files.length) void importFilesIntoComposer(files);
                    }}
                  />
                  <span
                    className={`canvas-agent-context-ring${contextRemaining <= 10 ? ' is-danger' : contextRemaining <= 25 ? ' is-warning' : ''}`}
                    aria-label={`上下文剩余 ${contextRemaining}%`}
                  >
                    <svg viewBox="0 0 18 18" aria-hidden="true">
                      <circle className="canvas-agent-context-ring-track" cx="9" cy="9" r={contextRingRadius} />
                      <circle
                        className="canvas-agent-context-ring-value"
                        cx="9"
                        cy="9"
                        r={contextRingRadius}
                        strokeDasharray={contextRingCircumference}
                        strokeDashoffset={contextRingCircumference * (1 - contextRemaining / 100)}
                      />
                    </svg>
                    <span className="canvas-agent-context-tip">
                      <strong>上下文剩余 {contextRemaining}%</strong>
                      {contextUsage ? (
                        <small>
                          已用 {formatContextTokens(contextUsage.usedTokens)} / {formatContextTokens(contextUsage.contextLimit)}
                          {' · '}缓存命中 {formatContextTokens(contextUsage.cacheReadTokens)}
                        </small>
                      ) : null}
                    </span>
                  </span>
                  {streaming && (
                    <button type="button" className="canvas-agent-send is-streaming"
                      onClick={stopStreaming} aria-label="停止生成" title="停止生成，保留草稿">
                      <span className="canvas-agent-send-spinner" aria-hidden="true" />
                      <span className="canvas-agent-send-stop" aria-hidden="true" />
                    </button>
                  )}
                  {(!streaming || showQueueAction) && (
                    <button
                      type="button"
                      className={`canvas-agent-send${showQueueAction ? ' is-enqueue' : ''}`}
                      onClick={showQueueAction ? enqueueComposerMessage : sendMessage}
                      disabled={!streaming && !input.trim() && !playbookId && attachments.length === 0}
                      aria-label={showQueueAction ? '加入待发送队列' : '发送'}
                      title={showQueueAction ? '加入待发送队列' : '发送'}
                    >
                      <ArrowUp aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
              </div>
              {menu === 'plus' || menu === 'materials' ? (
                <div className="canvas-agent-menu canvas-agent-menu-plus">
                  <button type="button" disabled={mediaUploading} onClick={() => attachmentInputRef.current?.click()}>
                    <Paperclip aria-hidden="true" />
                    {mediaUploading ? '上传素材中…' : '本地上传'}
                  </button>
                  <button type="button" disabled={scriptUploading} onClick={() => scriptInputRef.current?.click()}>
                    <FileText aria-hidden="true" />
                    {scriptUploading ? '解析脚本中…' : '上传脚本文档（txt/md/docx/pdf）'}
                  </button>
                  <button type="button" onClick={() => setMenu('materials')}>
                    <ImagePlus aria-hidden="true" />
                    素材库添加
                    <ChevronDown aria-hidden="true" />
                  </button>
                  {menu === 'materials' ? (
                    <div className="canvas-agent-submenu">
                      {renderNodes
                        .filter((node) => ['image', 'video', 'generator'].includes(String(node.type || '')))
                        .filter((node) => node.thumb || node.preview_url || node.output || node.imageUrl || node.videoUrl)
                        .slice(0, 20)
                        .map((node) => (
                          <button
                            key={node.id}
                            type="button"
                            onClick={() => {
                              addMention({
                                kind: 'node',
                                id: node.id,
                                label: String(node.title || node.id),
                                thumb: String(node.thumb || node.preview_url || ''),
                                preview: String(node.imageUrl || node.videoUrl || node.output || ''),
                                media: String(node.type || '') === 'video' ? 'video' : 'image',
                              });
                              setMenu('');
                            }}
                          >
                            {String(node.type || '') === 'video' ? <Film aria-hidden="true" /> : <ImageIcon aria-hidden="true" />}
                            <span>{String(node.title || node.id)}</span>
                          </button>
                        ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {menu === 'models' ? (
                <div className="canvas-agent-menu canvas-agent-menu-models">
                  <div className="canvas-agent-menu-tabs">
                    <button type="button" className={modelTab === 'image' ? 'is-active' : ''} onClick={() => setModelTab('image')}>图片</button>
                    <button type="button" className={modelTab === 'video' ? 'is-active' : ''} onClick={() => setModelTab('video')}>视频</button>
                  </div>
                  {pickerModels
                    .filter((item) => item.kind === 'model' && item.group === (modelTab === 'image' ? '图片' : '视频'))
                    .map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className="canvas-agent-model-row"
                        onClick={() => { setPreferredModel(item.id); setMenu(''); }}
                      >
                        {modelTab === 'image' ? <ImageIcon aria-hidden="true" /> : <Film aria-hidden="true" />}
                        <span>
                          <strong>{item.label}</strong>
                          <small>{item.group}模型 · 已接入</small>
                        </span>
                        <Plus aria-hidden="true" />
                      </button>
                    ))}
                  {!pickerModels.some((item) => item.kind === 'model' && item.group === (modelTab === 'image' ? '图片' : '视频')) ? (
                    <p className="canvas-agent-menu-empty">当前项目还没有已接入的{modelTab === 'image' ? '图片' : '视频'}模型。</p>
                  ) : null}
                </div>
              ) : null}
              {menu === 'skillPicker' ? (
                <div className="canvas-agent-menu canvas-agent-menu-skills">
                  {/* 兼容自检签名：setPlaybookId(playbook.id)；{playbook.when} */}
                  <div className="canvas-agent-menu-head">
                    <strong>Skill</strong>
                    <input value={skillSearch} onChange={(event) => setSkillSearch(event.target.value)} placeholder="搜索 Skill" />
                  </div>
                  <div className="canvas-agent-menu-tabs">
                    <button type="button" className={skillTab === 'all' ? 'is-active' : ''} onClick={() => setSkillTab('all')}>全部</button>
                    <button type="button" className={skillTab === 'mine' ? 'is-active' : ''} onClick={() => setSkillTab('mine')}>我的</button>
                  </div>
                  {[
                    ...agentPlaybooks.filter((item) => !item.hiddenInPicker).map((item) => ({ id: item.id, name: item.title, desc: item.when })),
                    ...canvasSkillRegistry.map((item) => ({ id: item.id, name: item.name, desc: item.description })),
                  ]
                    .filter((item, index, items) => items.findIndex((other) => other.id === item.id) === index)
                    .filter((item) => !skillSearch.trim() || `${item.name} ${item.id}`.toLowerCase().includes(skillSearch.toLowerCase()))
                    .filter((item, index) => skillTab === 'all' || index % 2 === 0)
                    .map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className="canvas-agent-skill-row"
                        onClick={() => { setPlaybookId(item.id); setMenu(''); }}
                      >
                        <span>
                          <strong>{item.name}</strong>
                          <small>{item.desc}</small>
                          <em>/{item.id}</em>
                        </span>
                        {playbookId === item.id ? <Check aria-hidden="true" /> : null}
                      </button>
                    ))}
                </div>
              ) : null}
              {menu === 'approval' ? (
                <div className="canvas-agent-menu canvas-agent-menu-mode">
                  <button type="button" onClick={() => { setApprovalMode('manual'); setMode('confirm'); setMenu(''); }}>
                    <Hand aria-hidden="true" />
                    <span>
                      <strong>手动生成</strong>
                      <small>每次生成前询问</small>
                    </span>
                    {approvalMode === 'manual' ? <Check aria-hidden="true" /> : null}
                  </button>
                  <button type="button" onClick={() => { setApprovalMode('auto'); setMode('auto'); setMenu(''); }}>
                    <RefreshCw aria-hidden="true" />
                    <span>
                      <strong>自动生成</strong>
                      <small>可直接消耗积分</small>
                    </span>
                    {approvalMode === 'auto' ? <Check aria-hidden="true" /> : null}
                  </button>
                  <p className="canvas-agent-menu-note">自动生成只对生成运行提案生效；建节点与本地 FFmpeg 仍免费直跑。</p>
                  {/* 兼容自检签名：手动确认：建/连/改直接落板，只有生成等审批卡；运行在任何模式下都要审批卡 */}
                </div>
              ) : null}
            </footer>
            {artifactsOpen ? (() => {
              const selected = artifactFiles.find((file) => file.path === artifactPath) || artifactFiles[0];
              return (
                <div className="canvas-agent-artifacts-drawer" role="dialog" aria-label="工作区文档">
                  <div className="canvas-agent-artifacts-head">
                    <div>
                      <strong>工作区文档</strong>
                      <small>只读文档 · 项目文档同画布跨会话共享（含版本锁），任务总览按当前会话隔离</small>
                    </div>
                    <div className="canvas-agent-artifacts-actions">
                      <button
                        type="button"
                        onClick={() => { if (selected) void navigator.clipboard?.writeText(selected.content); }}
                        title="复制全文"
                      >
                        <Copy aria-hidden="true" />
                        复制全文
                      </button>
                      <button type="button" aria-label="关闭工作区文档" onClick={() => setArtifactsOpen(false)}>
                        <X aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  {artifactFiles.length ? (
                    <div className="canvas-agent-artifacts-body">
                      <nav className="canvas-agent-artifacts-nav">
                        {artifactFiles.map((file) => (
                          <button
                            key={file.path}
                            type="button"
                            className={file.path === (selected?.path || '') ? 'is-active' : ''}
                            onClick={() => setArtifactPath(file.path)}
                          >
                            <span>{file.label}</span>
                            <div className="canvas-agent-artifact-badges">
                              {file.version ? <em className="canvas-agent-artifact-badge">v{file.version}</em> : null}
                              <em className="canvas-agent-artifact-badge">{file.shared ? '画布共享' : '当前会话'}</em>
                            </div>
                            <small>{new Date(file.updatedAt).toLocaleString('zh-CN')}</small>
                          </button>
                        ))}
                      </nav>
                      <article className="canvas-agent-artifacts-content">
                        {selected ? (
                          <div className="canvas-agent-artifact-meta-bar">
                            <span>{selected.path}</span>
                            <div className="canvas-agent-artifact-badges">
                              {selected.version ? <em className="canvas-agent-artifact-badge">v{selected.version}</em> : null}
                              <em className="canvas-agent-artifact-badge">{selected.shared ? '同画布共享文档' : '会话私有账本'}</em>
                            </div>
                          </div>
                        ) : null}
                        <AssistantMarkdown text={selected?.content || ''} {...assistantLinks} />
                      </article>
                    </div>
                  ) : (
                    <div className="canvas-agent-artifacts-empty">
                      当前画布与会话尚未生成工作区文档，进入制作流程后将自动记录。
                    </div>
                  )}
                </div>
              );
            })() : null}
          </motion.aside>
        ) : (
          <motion.button
            key="toggle"
            type="button"
            className="canvas-agent-toggle"
            onClick={() => setOpen(true)}
            initial={{ opacity: 0, x: 18, y: 20 }}
            animate={{ opacity: 1, x: 0, y: 0 }}
            exit={{ opacity: 0, x: 14 }}
            transition={spring}
            aria-label="打开 Canvas Agent"
          >
            <Bot aria-hidden="true" />
            <span>Agent</span>
          </motion.button>
        )}
      </AnimatePresence>
    </div>,
    portalRoot,
  );
}

