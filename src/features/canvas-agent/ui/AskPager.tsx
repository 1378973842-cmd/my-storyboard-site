import { useState } from 'react';
import { ASK_DEFAULT, defaultAskAnswer, type AskAnswer, type AskCard } from '../core/askCard';

export function AskPager({
  cards,
  answers,
  onSubmit,
}: {
  cards: AskCard[];
  answers?: AskAnswer[];
  onSubmit: (answers: AskAnswer[]) => void;
}) {
  const [index, setIndex] = useState(0);
  const [chosen, setChosen] = useState<AskAnswer[]>([]);
  const picked = chosen[index]?.selected || [];
  const draft = chosen[index]?.input || '';
  const [writing, setWriting] = useState(false);
  if (!cards.length) return null;
  const answeredAll = Boolean(answers && cards.every((card) => answers.some((answer) => (
    answer.cardId === card.id
    && (answer.skipped === true || (answer.selected?.length || 0) > 0 || Boolean(answer.input?.trim()))
  ))));
  if (answeredAll && answers) {
    return (
      <section className="canvas-agent-ask" aria-label="已询问">
        {cards.map((card) => {
          const answer = answers.find((item) => item.cardId === card.id);
          return (
            <div key={card.id}>
              <h4>{card.question}</h4>
              <p className="canvas-agent-ask-answer">
                {answer?.skipped || answer?.selected[0] === ASK_DEFAULT
                  ? '已跳过'
                  : answer?.input || answer?.selected.join('、')}
              </p>
            </div>
          );
        })}
      </section>
    );
  }
  const card = cards[Math.min(index, cards.length - 1)];
  const texts = card.options.filter((item) => item.type === 'text');
  const write = card.options.find((item) => item.type === 'input');
  const placeholder = write?.placeholder?.trim();
  const show = (page: number) => {
    setIndex(page);
    setWriting(Boolean(chosen[page]?.input));
  };
  const remember = (answer: AskAnswer, advance = false) => {
    const next = [...chosen];
    next[index] = answer;
    setChosen(next);
    if (!advance) return;
    if (index + 1 >= cards.length) {
      onSubmit(next.map(item => ({ ...item, input: item.input?.trim() || undefined })));
      return;
    }
    show(index + 1);
  };
  const current = { cardId: card.id, mode: card.mode, question: card.question };
  const canContinue = Boolean(picked.length || draft.trim());
  const advance = () => remember({ ...current, selected: picked, input: draft }, true);
  return (
    <section className="canvas-agent-ask is-pager" aria-label={card.question}>
      <div className="canvas-agent-ask-head">
        <h4>{card.question}</h4>
        <span className="canvas-agent-ask-state is-asking" aria-live="polite">
          {chosen[index]?.skipped ? '已跳过' : '询问中…'}
        </span>
        <div className="canvas-agent-ask-pager">
          <button type="button" onClick={() => show(index - 1)} disabled={!index} aria-label="上一题">‹</button>
          <span>{index + 1}/{cards.length}</span>
          <button type="button" onClick={() => show(index + 1)}
            disabled={(!canContinue && !chosen[index]?.skipped) || index + 1 >= cards.length} aria-label="下一题">›</button>
        </div>
      </div>
      <div key={card.id} className="canvas-agent-ask-options canvas-agent-ask-list">
        {texts.map((item, order) => (
          item.type === 'text' ? (
            <button
              key={item.label}
              type="button"
              className={picked.includes(item.label) ? 'is-picked' : ''}
              aria-pressed={picked.includes(item.label)}
              onClick={() => {
                setWriting(false);
                const selected = card.mode === 'multiple'
                  ? picked.includes(item.label) ? picked.filter(label => label !== item.label) : [...picked, item.label]
                  : [item.label];
                remember({ ...current, selected, ...(card.mode === 'multiple' && draft ? { input: draft } : {}) });
              }}
            ><i aria-hidden="true">{String.fromCharCode(65 + order)}</i><span>{item.label}</span></button>
          ) : null
        ))}
        <label className={writing || draft.trim() ? 'is-picked' : ''}>
          <span className="canvas-agent-ask-list-write">自己写</span>
          <input
            value={draft}
            placeholder={placeholder && placeholder !== '自己写' ? placeholder : '输入其他想法'}
            aria-label={placeholder || '自己写'}
            onFocus={() => {
              setWriting(true);
              if (card.mode === 'single' && picked.length) remember({ ...current, selected: [] });
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
              event.preventDefault();
              if (draft.trim()) advance();
            }}
            onChange={(event) => {
              remember({ ...current, selected: card.mode === 'single' ? [] : picked, input: event.target.value });
            }}
          />
        </label>
      </div>
      <div className="canvas-agent-ask-nav">
        <button type="button" className="canvas-agent-ask-skip" onClick={() => remember(defaultAskAnswer(card), true)}>跳过</button>
        <button type="button" disabled={!canContinue} onClick={advance}>
          {index === cards.length - 1 ? '提交' : '继续'}
        </button>
      </div>
    </section>
  );
}
