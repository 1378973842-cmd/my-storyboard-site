import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Film, Image as ImageIcon, Music2 } from 'lucide-react';
import { AssistantMarkdown } from './assistantMarkdown';
import { ASK_DEFAULT, RUN_EDIT_FIRST, type AskAnswer, type AskCard } from '../core/askCard';
import type { ApprovalControl, ApprovalNodePreview, ApprovalReference } from '../core/canvasFacade';
import { estimateBatchRunCost, type MediaPriceTable, type RunEstimate } from '../core/mediaPricing';

type EditParameter = (nodeId: string, field: ApprovalControl['key'], value: string) => void;

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });

function ReferenceButton({ item, inline, onLocate }: {
  item: ApprovalReference; inline?: boolean; onLocate?: (id: string) => void;
}) {
  const Icon = item.kind === 'video' ? Film : item.kind === 'audio' ? Music2 : ImageIcon;
  const [failedUrl, setFailedUrl] = useState('');
  const locate = () => onLocate?.(item.nodeId);
  return (
    <button type="button" className={inline ? 'canvas-agent-ref-pill' : 'canvas-agent-ref-thumb'}
      title={`双击定位到「${item.title}」`} aria-label={`${item.label}，定位到${item.title}`}
      onDoubleClick={locate} onClick={event => { if (event.detail === 0) locate(); }}>
      {item.thumbUrl && item.thumbUrl !== failedUrl
        ? <img src={item.thumbUrl} alt="" draggable={false} loading="lazy" onError={() => setFailedUrl(item.thumbUrl)} />
        : <Icon aria-hidden="true" size={inline ? 13 : 18} />}
      {inline ? item.label : <span>{item.index}</span>}
    </button>
  );
}

function ApprovalPreview({ id, node, estimate, title, checked, onToggle, onLocate, onEdit, draft, onDraft, saving }: {
  estimate?: RunEstimate;
  saving: boolean;
  draft?: string;
  onDraft: (value?: string) => void;
  id: string;
  node?: ApprovalNodePreview;
  title: string;
  checked: boolean;
  onToggle: () => void;
  onLocate?: (id: string) => void;
  onEdit?: EditParameter;
}) {
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const initialized = useRef(false);
  useLayoutEffect(() => {
    const area = promptRef.current;
    if (!area || initialized.current || !area.value) return;
    initialized.current = true;
    if (area === area.ownerDocument.activeElement || draft !== undefined) return;
    area.setSelectionRange(0, 0);
    area.scrollTop = 0;
  }, [node?.rawPrompt, node?.editablePrompt, draft]);
  const params = node ? [
    node.model, node.aspectRatio, node.resolution, node.duration,
    node.generateAudio === undefined ? '' : node.generateAudio ? '声音开' : '声音关',
  ].map(value => value?.trim()).filter(Boolean).join(' · ') : '';
  return (
    <article className={`canvas-agent-run-preview${checked ? '' : ' is-unchecked'}`}>
      <div className="canvas-agent-run-preview-head">
        <input type="checkbox" aria-label={`选择「${title}」`} checked={checked} disabled={saving} onChange={onToggle} />
        {node?.copies && (node.copies > 1 || node.groupSize) ? (
          <span>{node.groupSize ? `组内 ${node.groupSize} 张 × ${node.copies / node.groupSize} 份` : `${node.copies} 份`}</span>
        ) : null}
        <button type="button" title={`定位到「${title}」`} onClick={() => onLocate?.(id)}>{title}</button>
        {node?.prompt && <button type="button" onClick={() => onLocate?.(id)}>查看提示词</button>}
      </div>
      {node?.references.length ? (
        <div className="canvas-agent-ref-strip" role="group" aria-label="参考素材">
          {node.references.map(ref => (
            <ReferenceButton key={ref.kind + ref.index} item={ref} onLocate={onLocate} />
          ))}
        </div>
      ) : null}
      {node?.editablePrompt && onEdit ? (
        <textarea ref={promptRef} readOnly={saving} className="canvas-agent-run-prompt" rows={4} aria-label={`${title} · 提示词`}
          placeholder="输入提示词" aria-describedby={`prompt-save-${id}`}
          value={draft ?? node.rawPrompt ?? ''}
          onChange={event => onDraft(event.target.value)}
          onKeyDown={event => {
            event.stopPropagation();
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
          onBlur={() => {
            if (draft === undefined) return;
            onDraft();
            onEdit(id, 'prompt', draft);
          }}
        />
      ) : node && (
        <p className="canvas-agent-run-prompt" tabIndex={0}>
          {node.promptParts.map((part, i) => 'text' in part ? part.text : part.broken
            ? <span key={i} className="canvas-agent-ref-pill is-broken">{part.label}</span>
            : <ReferenceButton key={i} inline item={part} onLocate={onLocate} />)}
        </p>
      )}
      {node?.editablePrompt && onEdit && (
        <small className="canvas-agent-prompt-hint" id={`prompt-save-${id}`}>失焦或 Ctrl / ⌘ + Enter 保存</small>
      )}
      {onEdit && node?.controls?.length ? (
        <div className="canvas-agent-run-controls">
          {node.controls.map(({ key, label, options, value }) => {
            const current = options.find(option => option.value === value);
            const text = current?.label || value || '未设置';
            return (
              <label key={key} title={node.readOnly ? '锁定或运行中，暂不可编辑' : `${label} · ${text}`}>
                <span>{text}</span>
                <select aria-label={`${title} · ${label}`} value={value} disabled={saving || node.readOnly}
                  onChange={event => onEdit(id, key, event.target.value)}>
                  {!current && <option disabled value={value}>{text}</option>}
                  {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
            );
          })}
        </div>
      ) : params && <div className="canvas-agent-run-params" title={params}>{params}</div>}
      {estimate && (
        <div className="canvas-agent-run-cost">
          <span>{estimate.detail}</span>
          <strong>{estimate.status === 'priced' ? `预计 ${usd.format(estimate.costUsd)}` : '按实扣'}</strong>
        </div>
      )}
    </article>
  );
}

export function AskCardView({
  card,
  saving = false,
  allowApprove = true,
  answer,
  nodeLabels,
  previews,
  prices,
  onSubmit,
  onEdit,
  onLocateNode,
}: {
  card: AskCard;
  saving?: boolean;
  allowApprove?: boolean;
  answer?: AskAnswer;
  nodeLabels?: Record<string, string>;
  previews?: ReadonlyMap<string, ApprovalNodePreview>;
  prices?: MediaPriceTable;
  onSubmit: (answer: AskAnswer, selectedNodeIds: string[]) => void;
  onEdit?: EditParameter;
  onLocateNode?: (nodeId: string) => void;
}) {
  const [excluded, setExcluded] = useState<string[]>([]);
  const ids = card.node_keys || [];
  const selectedIds = ids.filter(id => !excluded.includes(id));
  const count = selectedIds.length;
  const copies = selectedIds.reduce((sum, id) => sum + (previews?.get(id)?.copies || 0), 0);
  // 只保留正在输入的草稿。失焦后由快照提供正文，写入被拒时自然恢复原文。
  const [promptDraft, setPromptDraft] = useState<{ id: string; value: string } | null>(null);
  useEffect(() => {
    if (promptDraft && (!ids.includes(promptDraft.id) || !previews?.get(promptDraft.id)?.editablePrompt)) {
      setPromptDraft(null);
    }
  }, [promptDraft, ids, previews]);
  const [picked, setPicked] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const [editingPlan, setEditingPlan] = useState(false);
  const locked = Boolean(answer && (answer.skipped === true || (answer.selected?.length || 0) > 0 || answer.input?.trim()));
  const quote = card.mode === 'approve_run_node' && !locked && prices
    ? estimateBatchRunCost(ids.map(id => ({ input: previews?.get(id)?.costInput, selected: !excluded.includes(id) })), prices)
    : undefined;
  const texts = card.options.filter((item) => item.type === 'text');
  const inputs = card.options.filter((item) => item.type === 'input');
  const send = (selected: string[], input = '') => {
    if (locked) return;
    onSubmit({
      cardId: card.id,
      mode: card.mode,
      question: card.question,
      selected,
      ...(input.trim() ? { input: input.trim() } : {}),
    }, selected[0] === '批准' ? selectedIds : []);
  };
  if (card.mode === 'plan') {
    return (
      <>
        <strong>执行计划 · 待确认</strong>
        <div className="canvas-agent-plan-body">
          <AssistantMarkdown text={card.context || ''} />
        </div>
        <small>同意计划仅确认方案范围，不会立即产生生成费用</small>
        {editingPlan && (
          <textarea autoFocus rows={3} value={draft} aria-label="修改意见" placeholder="希望怎样调整计划？"
            onChange={event => setDraft(event.target.value)} />
        )}
        <div className="canvas-agent-plan-actions">
          <button type="button" onClick={() => send(['取消'])}>取消</button>
          <button type="button" aria-expanded={editingPlan} onClick={() => setEditingPlan(!editingPlan)}>
            {editingPlan ? '返回' : '修改意见'}
          </button>
          {editingPlan
            ? <button type="button" disabled={!draft.trim()} onClick={() => send(['修改意见'], draft)}>提交意见</button>
            : <button type="button" onClick={() => send(['同意开始'])}>同意开始</button>}
        </div>
      </>
    );
  }
  const skip = () => {
    if (locked) return;
    onSubmit({ cardId: card.id, mode: card.mode, question: card.question, selected: [], skipped: true }, []);
  };
  return (
    <section className={`canvas-agent-ask is-${card.mode}`} aria-label={card.question}>
      {card.mode !== 'approve_run_node' && <h4>{card.question}</h4>}
      {card.context ? <p className="canvas-agent-ask-context">{card.context}</p> : null}
      {card.mode === 'approve_run_node' && card.node_keys?.length ? (
        <div className="canvas-agent-run-previews" data-scrollable={ids.length > 2 || undefined}>
          {ids.map((id, i) => (
            <ApprovalPreview key={id} id={id} node={previews?.get(id)} estimate={quote?.estimates[i]} onEdit={onEdit} saving={saving}
              title={previews?.get(id)?.title || nodeLabels?.[id] || '暂无节点预览'}
              draft={promptDraft?.id === id ? promptDraft.value : undefined}
              onDraft={value => setPromptDraft(value === undefined || value === previews?.get(id)?.rawPrompt ? null : { id, value })}
              checked={!excluded.includes(id)}
              onToggle={() => setExcluded(old => old.includes(id) ? old.filter(item => item !== id) : [...old, id])}
                onLocate={onLocateNode} />
          ))}
        </div>
      ) : card.node_keys?.length ? (
        <p className="canvas-agent-ask-nodes" title={card.node_keys.join(' ')}>
          {card.node_keys.map((id) => (
            <button
              key={id}
              type="button"
              className="canvas-agent-ask-node"
              onClick={(event) => {
                event.stopPropagation();
                onLocateNode?.(id);
              }}
            >
              {nodeLabels?.[id] || id}
            </button>
          ))}
        </p>
      ) : null}
      {locked ? (
        <p className="canvas-agent-ask-answer">
          {answer?.skipped || answer?.selected[0] === ASK_DEFAULT
            ? '已跳过'
            : answer?.input || answer?.selected.join('、')}
        </p>
      ) : card.mode === 'approve_run_node' ? (
        <footer className="canvas-agent-run-footer">
          <div className="canvas-agent-run-secondary">
            <span className="canvas-agent-run-total" aria-live="polite" aria-atomic="true">
              已选择 {count}{ids.length > 1 ? `/${ids.length}` : ''} 个节点{copies > 0 ? ` · 共生成 ${copies} 份` : ''}
              {count > 0 && <strong>
                {!quote ? '正在获取单价…' : quote.pricedCount
                  ? `预计 ${usd.format(quote.pricedTotal)}${quote.unpricedCount ? ` + ${quote.unpricedCount} 项按实扣` : ''}`
                  : '按实际消耗计费'}
              </strong>}
            </span>
            <div>
              <button type="button" disabled={saving} onClick={() => send([RUN_EDIT_FIRST])}>{RUN_EDIT_FIRST}</button>
              <button type="button" disabled={saving} onClick={skip}>跳过</button>
            </div>
          </div>
          <div className="canvas-agent-run-actions">
            <button type="button" disabled={saving} onClick={() => send(['拒绝'])}>拒绝</button>
            <button type="button" className="is-approve" disabled={!allowApprove || !count || !!promptDraft} onClick={() => send(['批准'])}>
              {count && count < ids.length ? '批准所选' : '批准'}
            </button>
          </div>
        </footer>
      ) : (
        <>
          <p className="canvas-agent-ask-state is-asking">询问中…</p>
          <div className="canvas-agent-ask-options">
            {texts.map((item) => (
              item.type === 'text' ? (
                <button
                  key={item.label}
                  type="button"
                  className={picked.includes(item.label) ? 'is-picked' : ''}
                  onClick={() => {
                    if (card.mode === 'multiple') {
                      setPicked((current) => (
                        current.includes(item.label)
                          ? current.filter((label) => label !== item.label)
                          : [...current, item.label]
                      ));
                      return;
                    }
                    send([item.label]);
                  }}
                >
                  {item.label}
                </button>
              ) : null
            ))}
          </div>
          {inputs.map((item, index) => (
            item.type === 'input' ? (
              <form
                key={`input-${index}`}
                className="canvas-agent-ask-write"
                onSubmit={(event) => {
                  event.preventDefault();
                  const input = draft.trim();
                  if (card.mode === 'multiple') {
                    if (!picked.length && !input) return;
                    send(picked, input);
                    return;
                  }
                  if (!input) return;
                  send([], input);
                }}
              >
                <input
                  value={draft}
                  placeholder={item.placeholder || '自己写'}
                  aria-label={item.placeholder || '自己写'}
                  onChange={(event) => setDraft(event.target.value)}
                />
                <button type="submit">{card.mode === 'multiple' ? '提交' : '发送'}</button>
              </form>
            ) : null
          ))}
          {card.mode === 'multiple' && !inputs.length ? (
            <button type="button" onClick={() => picked.length && send(picked)}>提交</button>
          ) : null}
          <div className="canvas-agent-ask-nav">
            <button type="button" className="canvas-agent-ask-skip" onClick={skip}>跳过</button>
          </div>
        </>
      )}
    </section>
  );
}
