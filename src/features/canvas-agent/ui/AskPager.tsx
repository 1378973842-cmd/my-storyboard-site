import { useEffect, useRef, useState, type DragEvent } from 'react';
import { Paperclip, X } from 'lucide-react';
import { ASK_DEFAULT, defaultAskAnswer, type AskAnswer, type AskCard } from '../core/askCard';

const requiresImage = (card: AskCard) => card.mode === 'upload' && card.required;
const hasAnswer = (card: AskCard, answer?: AskAnswer, images?: File[]) =>
  Boolean(images?.length || (!requiresImage(card) && (answer?.selected.length || answer?.input?.trim())));

function ImagePreview({ file, onRemove }: { file: File; onRemove: () => void }) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (image.current) image.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <div className="canvas-agent-ask-thumb">
      <img ref={image} alt={file.name} draggable={false} />
      <button type="button" aria-label={`移除 ${file.name}`} onClick={onRemove}><X size={12} /></button>
    </div>
  );
}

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
  const [dragging, setDragging] = useState(false);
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
    setError('');
    setIndex(page);
    setWriting(Boolean(chosen[page]?.input));
  };
  const finish = async (drafts: AskAnswer[]) => {
    if (uploading) return;
    // 翻页可能留下空位。先查必填图片，普通题只有用户明确跳过才算已处理。
    const missing = cards.findIndex((item, i) => requiresImage(item) && !files[i]?.length);
    const blank = missing >= 0 ? missing : cards.findIndex((item, i) =>
      !drafts[i]?.skipped && !hasAnswer(item, drafts[i], files[i]));
    if (blank >= 0) {
      show(blank);
      setError(missing >= 0 ? `请为第 ${blank + 1} 题上传必填图片。` : `请回答第 ${blank + 1} 题，或点击「跳过」。`);
      return;
    }
    const batch = cards.map((_, i) => ({ ...drafts[i], input: drafts[i].input?.trim() || undefined }));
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
    setError('');
    const next = [...chosen];
    next[index] = answer;
    setChosen(next);
    if (!advance) return;
    if (index + 1 >= cards.length) {
      void finish(next);
      return;
    }
    show(index + 1);
  };
  const current = { cardId: card.id, mode: card.mode, question: card.question };
  const required = requiresImage(card);
  const canContinue = hasAnswer(card, chosen[index], images);
  const addImages = (incoming: File[]) => {
    const added = incoming.filter(file => file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name));
    if (!added.length) return setError('请选择图片文件。');
    setFiles({ ...files, [index]: [...images, ...added] });
    remember({ ...current, selected: picked, input: draft });
  };
  const advance = () => remember({ ...current, selected: picked, input: draft }, true);
  const handleDrag = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (uploading) return;
    if (event.type === 'drop') {
      setDragging(false);
      const dropped = [...event.dataTransfer.files];
      if (dropped.length) addImages(dropped);
    } else if (event.type === 'dragleave') {
      // 子元素之间移动时保留高亮，离开整张卡再清除。
      const next = event.relatedTarget;
      if (!(next instanceof Node && event.currentTarget.closest('.is-pager')?.contains(next))) setDragging(false);
    } else {
      event.dataTransfer.dropEffect = 'copy';
      setDragging(true);
    }
  };
  const dropHandlers = onUpload ? {
    onDragEnter: handleDrag, onDragOver: handleDrag, onDragLeave: handleDrag, onDrop: handleDrag,
  } : {};
  const attach = onUpload && (
    <button type="button" className="canvas-agent-ask-attach" aria-label="上传图片"
      title="选择图片，也可拖拽或粘贴" onClick={() => picker.current?.click()}>
      <Paperclip size={16} />
    </button>
  );
  const previews = images.length > 0 && (
    <div className="canvas-agent-ask-thumbs">
      {images.map((file, i) => (
        <ImagePreview key={i} file={file}
          onRemove={() => setFiles({ ...files, [index]: images.filter((_, j) => j !== i) })} />
      ))}
    </div>
  );
  return (
    <section className={`canvas-agent-ask is-pager${dragging ? ' is-dragging' : ''}`}
      aria-label={card.question} aria-busy={uploading} {...dropHandlers}
      onPaste={event => {
        if (!onUpload || uploading) return;
        const data = event.clipboardData;
        const incoming = data.files.length ? [...data.files] : [...data.items]
          .map(item => item.getAsFile()).filter((file): file is File => Boolean(file));
        if (!incoming.length) return;
        event.preventDefault();
        event.stopPropagation();
        addImages(incoming);
      }}>
      <div className="canvas-agent-ask-head" inert={uploading}>
        <h4>{card.question}{required && <span className="canvas-agent-ask-required">必填</span>}</h4>
        <span className="canvas-agent-ask-state is-asking" aria-live="polite">
          {chosen[index]?.skipped ? '已跳过' : '询问中…'}
        </span>
        <div className="canvas-agent-ask-pager">
          <button type="button" onClick={() => show(index - 1)} disabled={index <= 0 || uploading} aria-label="上一题">‹</button>
          <span>{index + 1}/{cards.length}</span>
          <button type="button" onClick={() => show(index + 1)}
            disabled={index + 1 >= cards.length || uploading} aria-label="下一题">›</button>
        </div>
      </div>
      {onUpload && <input hidden ref={picker} type="file" accept="image/*" multiple disabled={uploading}
        onChange={event => {
          const pickedFiles = [...(event.currentTarget.files || [])];
          event.currentTarget.value = '';
          if (pickedFiles.length) addImages(pickedFiles);
        }} />}
      <div key={card.id} className="canvas-agent-ask-options canvas-agent-ask-list" inert={uploading}>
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
                const concept = cards.length === 1 && card.id.startsWith('product-photo-')
                  && item.label.includes('先按概念款试拍') && !images.length && !draft.trim();
                remember({ ...current, selected, ...(card.mode === 'multiple' && draft ? { input: draft } : {}) }, concept);
              }}
            ><i aria-hidden="true">{String.fromCharCode(65 + order)}</i><span>{item.label}</span></button>
          ) : null
        ))}
        {card.mode === 'upload' ? (
          <div className={`canvas-agent-ask-upload-box${dragging ? ' is-dragging' : ''}`} {...dropHandlers}>
            <textarea
              className="canvas-agent-composer-input" rows={3} value={draft}
              aria-label={card.question} placeholder={placeholder}
              onChange={event => remember({ ...current, selected: [], input: event.target.value })}
              onKeyDown={event => {
                event.stopPropagation();
                if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing) return;
                event.preventDefault();
                if (canContinue && !event.repeat) advance();
              }}
            />
            {previews}
            {onUpload && <div className="canvas-agent-ask-upload-tools">
              {attach}
              <span>{dragging ? '松手添加图片' : '点击 / 拖拽 / 粘贴图片'}</span>
            </div>}
          </div>
        ) : (
          <>
            <div className={`canvas-agent-ask-entry${writing || draft.trim() ? ' is-picked' : ''}`}>
              <label>
                <span className="canvas-agent-ask-list-write">自己写</span>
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
              {attach}
            </div>
            {previews}
          </>
        )}
      </div>
      {error && <div role="alert">{error}</div>}
      <div className="canvas-agent-ask-nav" inert={uploading}>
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
