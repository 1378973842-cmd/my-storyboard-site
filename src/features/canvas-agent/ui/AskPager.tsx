import { useRef, useState } from 'react';
import { Paperclip, X } from 'lucide-react';
import { ASK_DEFAULT, defaultAskAnswer, type AskAnswer, type AskCard } from '../core/askCard';

export function AskPager({
  cards,
  answers,
  onSubmit,
  onUpload,
}: {
  cards: AskCard[];
  answers?: AskAnswer[];
  onSubmit: (answers: AskAnswer[]) => void;
  onUpload?: (files: File[]) => Promise<NonNullable<AskAnswer['uploads']>>;
}) {
  const [index, setIndex] = useState(0);
  const [chosen, setChosen] = useState<AskAnswer[]>([]);
  const picked = chosen[index]?.selected || [];
  const draft = chosen[index]?.input || '';
  const [writing, setWriting] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<Record<number, File[]>>({});
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const images = files[index] || [];
  if (!cards.length) return null;
  const answeredAll = Boolean(answers && cards.every((card) => answers.some((answer) => (
    answer.cardId === card.id
    && (answer.skipped === true || (answer.selected?.length || 0) > 0 || Boolean(answer.input?.trim() || answer.uploads?.length))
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
                  : [...(answer?.selected || []), answer?.input, ...(answer?.uploads || []).map(n => n.title)].filter(Boolean).join('、')}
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
  const finish = async (batch: AskAnswer[]) => {
    if (uploading) return;
    const pending = batch.flatMap((answer, i) => answer.skipped ? [] : files[i] || []);
    if (!pending.length) return onSubmit(batch);
    if (!onUpload) return;
    setUploading(true);
    setError('');
    try {
      const nodes = await onUpload(pending);
      if (!picker.current) return;
      if (nodes.length !== pending.length) throw new Error('部分图片未能落板，请检查图片后重试。');
      let offset = 0;
      onSubmit(batch.map((answer, i) => {
        const count = answer.skipped ? 0 : files[i]?.length || 0;
        const uploads = nodes.slice(offset, offset + count).map(({ id, title }) => ({ id, title }));
        offset += count;
        return count ? { ...answer, uploads } : answer;
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : '图片上传失败，请重试。');
    } finally {
      setUploading(false);
    }
  };
  const remember = (answer: AskAnswer, advance = false) => {
    const next = [...chosen];
    next[index] = answer;
    setChosen(next);
    if (!advance) return;
    if (index + 1 >= cards.length) {
      void finish(next.map(item => ({ ...item, input: item.input?.trim() || undefined })));
      return;
    }
    show(index + 1);
  };
  const current = { cardId: card.id, mode: card.mode, question: card.question };
  const required = card.mode === 'upload' && card.required;
  const canContinue = Boolean(images.length || (!required && (picked.length || draft.trim())));
  const addImages = (incoming: File[]) => {
    const added = incoming.filter(file => file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name));
    if (!added.length) return setError('请选择图片文件。');
    setError('');
    setFiles({ ...files, [index]: [...images, ...added] });
    remember({ ...current, selected: picked, input: draft });
  };
  const advance = () => remember({ ...current, selected: picked, input: draft }, true);
  return (
    <section className="canvas-agent-ask is-pager" aria-label={card.question} inert={uploading}
      onPaste={event => {
        if (!onUpload) return;
        const data = event.clipboardData;
        const incoming = data.files.length ? [...data.files] : [...data.items]
          .map(item => item.getAsFile()).filter((file): file is File => Boolean(file));
        if (!incoming.length) return;
        event.preventDefault();
        event.stopPropagation();
        addImages(incoming);
      }}>
      <div className="canvas-agent-ask-head">
        <h4>{card.question}{required ? '（图片必填）' : ''}</h4>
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
        <div className="canvas-agent-ask-entry">
          <label className={writing || draft.trim() ? 'is-picked' : ''}>
            <span className="canvas-agent-ask-list-write">{card.mode === 'upload' ? '说明' : '自己写'}</span>
            <input
              value={draft}
              placeholder={placeholder && placeholder !== '自己写' ? placeholder : '输入其他想法'}
              aria-label={placeholder || '自己写'}
              onFocus={() => setWriting(true)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                event.preventDefault();
                if (canContinue) advance();
              }}
              onChange={(event) => {
                remember({ ...current, selected: card.mode === 'single' ? [] : picked, input: event.target.value });
              }}
            />
          </label>
          {onUpload && <>
            <input hidden ref={picker} type="file" accept="image/*" multiple onChange={event => {
              const pickedFiles = [...(event.currentTarget.files || [])];
              event.currentTarget.value = '';
              if (pickedFiles.length) addImages(pickedFiles);
            }} />
            <button type="button" aria-label="上传图片" title="选择图片，也可粘贴图片" onClick={() => picker.current?.click()}>
              <Paperclip size={16} />
            </button>
          </>}
        </div>
        {images.map((file, i) => (
          <button key={i} type="button" aria-label={`移除 ${file.name}`}
            onClick={() => setFiles({ ...files, [index]: images.filter((_, j) => j !== i) })}>
            <X size={14} /><span>{file.name}</span>
          </button>
        ))}
      </div>
      {error && <div role="alert">{error}</div>}
      <div className="canvas-agent-ask-nav">
        {!required && <button type="button" className="canvas-agent-ask-skip" onClick={() => {
          setFiles({ ...files, [index]: [] });
          remember(defaultAskAnswer(card), true);
        }}>跳过</button>}
        <button type="button" disabled={!canContinue} onClick={advance}>
          {uploading ? '上传中…' : index === cards.length - 1 ? '提交' : '继续'}
        </button>
      </div>
    </section>
  );
}
