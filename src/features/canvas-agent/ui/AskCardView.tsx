import { useState } from 'react';
import { ASK_DEFAULT, RUN_EDIT_FIRST, type AskAnswer, type AskCard } from '../core/askCard';
import type { ApprovalNodePreview } from '../core/canvasFacade';

function ApprovalPreview({ node, onLocate }: { node: ApprovalNodePreview; onLocate: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const params = [
    node.model, node.aspectRatio, node.resolution, node.duration,
    node.generateAudio === undefined ? '' : node.generateAudio ? '声音开' : '声音关',
  ].map(value => value?.trim()).filter(Boolean).join(' · ');
  return (
    <article className="canvas-agent-run-preview">
      <div className="canvas-agent-run-preview-head">
        <button type="button" title={`定位到「${node.title}」`} onClick={onLocate}>{node.title}</button>
        {node.prompt && (
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
            {expanded ? '收起提示词' : '查看提示词'}
          </button>
        )}
      </div>
      {node.prompt && <p className={expanded ? 'is-expanded' : ''}>{node.prompt}</p>}
      {params && <div className="canvas-agent-run-params" title={params}>{params}</div>}
    </article>
  );
}

export function AskCardView({
  card,
  answer,
  nodeLabels,
  previews,
  onSubmit,
  onLocateNode,
}: {
  card: AskCard;
  answer?: AskAnswer;
  nodeLabels?: Record<string, string>;
  previews?: ReadonlyMap<string, ApprovalNodePreview>;
  onSubmit: (answer: AskAnswer) => void;
  onLocateNode?: (nodeId: string) => void;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const locked = Boolean(answer && (answer.skipped === true || (answer.selected?.length || 0) > 0 || answer.input?.trim()));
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
    });
  };
  const skip = () => {
    if (locked) return;
    onSubmit({ cardId: card.id, mode: card.mode, question: card.question, selected: [], skipped: true });
  };
  return (
    <section className={`canvas-agent-ask is-${card.mode}`} aria-label={card.question}>
      {card.mode !== 'approve_run_node' && <h4>{card.question}</h4>}
      {card.context ? <p className="canvas-agent-ask-context">{card.context}</p> : null}
      {card.mode === 'approve_run_node' && card.node_keys?.length ? (
        <div className="canvas-agent-run-previews">
          {card.node_keys.map(id => {
            const node = previews?.get(id);
            return node
              ? <ApprovalPreview key={id} node={node} onLocate={() => onLocateNode?.(id)} />
              : <span key={id}>{nodeLabels?.[id] || '暂无节点预览'}</span>;
          })}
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
            <span>{card.node_keys?.length || 0} 个节点待运行</span>
            <div>
              <button type="button" onClick={() => send([RUN_EDIT_FIRST])}>{RUN_EDIT_FIRST}</button>
              <button type="button" onClick={skip}>跳过</button>
            </div>
          </div>
          <div className="canvas-agent-run-actions">
            <button type="button" onClick={() => send(['拒绝'])}>拒绝</button>
            <button type="button" className="is-approve" onClick={() => send(['批准'])}>批准</button>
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
