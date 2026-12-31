import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { ArrowDownToLine, Captions, ChevronLeft, ChevronRight, Clapperboard, Film, LockKeyhole,
  AudioLines, Minus, Music2, Pause, Play, Plus, Save, SkipBack, SkipForward, Trash2, X } from 'lucide-react';
import { v4 as uuid } from 'uuid';
import { captionLayout, computeTimelineExportDigest, normalizeTimelineCaptions, normalizeTimelineSpec, type TimelineAudioTrack, type TimelineCaption,
  type TimelineClip, type TimelineSpec } from '../../lib/timelineSpec';
import { audioSource, clock, prepareTimeline, previewOriginalAudio, stackBlocks, type Metadata, type OriginalAudioTrack, type Selection,
  type Source, type TimelineSession, type TimeMap } from './timelineEditor';
import './timeline-editor.css';

type Lane = Selection['lane'];
const lanes = { video: '视频', audio: '音频', caption: '字幕' };
const positions = { bottom: '底部', center: '居中', top: '顶部' };
const styles = { standard: '标准', title: '标题', bilingual: '双语', outline: '描边' };
const roles = { bgm: '背景音乐', voice: '配音', sfx: '音效' };
const presets = { '': '保持源', '1920x1080': '16:9 · 1080p', '1080x1920': '9:16 · 1080p',
  '1280x720': '16:9 · 720p', '720x1280': '9:16 · 720p' };
const round = (s: number) => +s.toFixed(4);
const clamp = (n: number, max: number) => Math.max(0, Math.min(Number.isFinite(n) ? n : 0, max));

function useMetadata(spec: TimelineSpec, sources: Map<string, Source>) {
  const [data, setData] = useState(new Map<string, Metadata>());
  // 只探测已剪入的素材。相同 URL 的多个片段共享一次 metadata 读取。
  const urls = JSON.stringify([...new Set([...spec.clips.map(c => sources.get(c.sourceNodeId)?.url),
    ...spec.audioTracks.map(t => audioSource(t, sources))].filter(Boolean))].sort());
  useEffect(() => {
    const pending = new Set<() => void>();
    for (const url of JSON.parse(urls) as string[]) {
      if (data.has(url)) continue;
      const media = document.createElement('video');
      const cleanup = () => {
        pending.delete(cleanup);
        clearTimeout(timer);
        media.onloadedmetadata = media.onerror = null;
        media.removeAttribute('src');
        media.load();
      };
      const finish = () => {
        const info = { duration: Number.isFinite(media.duration) ? media.duration : 0,
          width: media.videoWidth, height: media.videoHeight };
        cleanup();
        setData(old => new Map(old).set(url, info));
      };
      const timer = window.setTimeout(finish, 15000);
      pending.add(cleanup);
      media.preload = 'metadata';
      media.onloadedmetadata = media.onerror = finish;
      media.src = url;
    }
    return () => pending.forEach(clear => clear());
  }, [urls]);
  return data;
}

function gain(item: TimelineClip | TimelineAudioTrack, elapsed: number, duration: number) {
  const v = item.volume === 0 ? 0 : item.decibel === undefined ? item.volume ?? 1 : 10 ** (item.decibel / 20);
  const fadeIn = item.fadeInSec ? clamp(elapsed / item.fadeInSec, 1) : 1;
  const fadeOut = item.fadeOutSec ? clamp((duration - elapsed) / item.fadeOutSec, 1) : 1;
  return clamp(v * fadeIn * fadeOut, 1);
}

function AudioPreview({ track, url, duration, time, playing }: {
  track: TimelineAudioTrack | OriginalAudioTrack; url: string; duration: number; time: number; playing: boolean;
}) {
  const ref = useRef<HTMLAudioElement>(null);
  const elapsed = time - track.startTime;
  const start = track.sourceStartSec ?? 0;
  const length = Math.min(duration, track.sourceEndSec ?? duration) - start;
  const active = playing && elapsed >= 0 && elapsed < length && track.volume !== 0;
  useEffect(() => {
    const audio = ref.current;
    if (!audio || !active) return;
    audio.currentTime = start + elapsed;
    void audio.play().catch(() => {});
    return () => audio.pause();
  }, [active, url]);
  useEffect(() => {
    if (!ref.current || !active) return;
    ref.current.volume = gain(track, elapsed, length);
    if (Math.abs(ref.current.currentTime - start - elapsed) > 0.15) ref.current.currentTime = start + elapsed;
  }, [time, active, track, length]);
  return active ? <audio ref={ref} hidden src={url} /> : null;
}

function SubtitleOverlay({ captions, time, width, height }: {
  captions: TimelineCaption[]; time: number; width: number; height: number;
}) {
  const layout = useMemo(() => captionLayout(width, height), [width, height]);
  return Object.keys(positions).map(position => (
    <div className={'te-captions te-' + position} key={position} style={{ insetBlock: layout.vertical / height * 100 + '%' }}>
      {captions.filter(c => (c.position ?? 'bottom') === position && time >= c.startSec && time < c.endSec).map(c => {
        const { px, sub, main, second } = layout.measure(c);
        return <div key={c.id} className={'te-sub te-' + c.style} style={{ fontSize: px / height * 100 + 'cqh' }}>
          {main.join('\n')}{second.length > 0 && <span style={{ fontSize: sub / px + 'em' }}>{second.join('\n')}</span>}
        </div>;
      })}
    </div>
  ));
}

function Preview({ spec, sources, metadata, map, time, playing, setTime, setPlaying, onError }: {
  spec: TimelineSpec; sources: Map<string, Source>; metadata: Map<string, Metadata>; map: TimeMap;
  time: number; playing: boolean; setTime: (time: number) => void; setPlaying: (on: boolean) => void;
  onError: (error: string) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const total = map.at(-1)?.outputEndSec ?? 0;
  const original = useMemo(() => previewOriginalAudio(spec, map, sources), [spec, map, sources]);
  const row = map.find(m => time < m.outputEndSec) ?? map.at(-1);
  const source = row && sources.get(row.sourceNodeId);
  const first = metadata.get(sources.get(map[0]?.sourceNodeId)?.url);
  const width = spec.width || first?.width || 1920, height = spec.height || first?.height || 1080;
  const clip = row && spec.clips[row.index];
  const elapsed = row ? time - row.outputStartSec : 0;
  const sourceTime = row ? row.sourceInSec + clamp(elapsed, row.durationSec - 0.001) : 0;
  // 播放用媒体时钟，避免缓冲和切源期间墙钟先走。跨段时重新定位，即使两段来自同一 URL。
  useLayoutEffect(() => {
    const el = video.current;
    if (!el || !row) return;
    let frame = 0, disposed = false;
    const advance = () => {
      if (disposed) return;
      if (row.outputEndSec >= total) setPlaying(false);
      setTime(row.outputEndSec);
    };
    const tick = () => {
      if (el.ended || el.currentTime >= row.sourceOutSec) { advance(); return; }
      if (!el.seeking) setTime(row.outputStartSec + Math.max(0, el.currentTime - row.sourceInSec));
      frame = requestAnimationFrame(tick);
    };
    const start = () => {
      el.currentTime = sourceTime;
      if (!playing) return;
      void el.play().then(() => { if (!disposed) tick(); }).catch(() => {
        if (!disposed) { setPlaying(false); onError('无法播放源视频，请检查格式或权限。'); }
      });
    };
    if (el.readyState >= 1) start();
    else el.addEventListener('loadedmetadata', start, { once: true });
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      el.removeEventListener('loadedmetadata', start);
      el.pause();
    };
  }, [row, playing, playing ? null : sourceTime]);
  useLayoutEffect(() => {
    if (video.current && clip) video.current.volume = gain(clip, elapsed, row.durationSec);
  }, [clip, row, elapsed]);
  return <div className="te-stage">
    {source ? <>
      <div className="te-image" style={{ aspectRatio: width / height, width: 'min(100cqw, ' + width / height * 100 + 'cqh)' }}>
        <video key={clip.clipId} ref={video} playsInline preload="auto" src={source.url} muted={original.muted[row.index]}
          onError={() => { setPlaying(false); onError('源视频无法播放，请检查素材。'); }} />
        <SubtitleOverlay captions={spec.captions || []} time={time} width={width} height={height} />
      </div>
      {original.tracks.map(({ track, url, endTime }) => (
        <AudioPreview key={track.clipId} url={url} track={track} duration={track.sourceEndSec}
          playing={playing && time < endTime} time={time} />
      ))}
      {spec.audioTracks.map(t => {
        const url = audioSource(t, sources);
        return url && <AudioPreview key={t.trackId} url={url} track={t} duration={metadata.get(url)?.duration ?? 0}
          playing={playing} time={time} />;
      })}
    </> : <div className="te-placeholder"><Film size={34} />{spec.clips.length ? '等待有效的视频片段' : '从视频轨添加素材，开始剪辑'}</div>}
  </div>;
}

type Block = { start: number; end: number; title: string; subtitle?: string; id: string };
function Tracks({ tracks, total, time, selected, pick, seek, zoom, playing }: {
  tracks: Record<Lane, Block[]>; total: number; time: number; selected: Selection; zoom: number; playing: boolean;
  pick: (selection: Selection) => void; seek: (sec: number) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const scale = total || 1;
  const percent = (t: number) => clamp(t / scale, 1) * 100 + '%';
  const [width, setWidth] = useState(640);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(scroller.current);
    return () => observer.disconnect();
  }, []);
  const step = [0.05,0.1,0.25,0.5,1,2,5,10,15,30,60,120,300,600,1800,3600]
    .find(n => scale / n <= width * zoom / 74) || scale;
  const ticks = Array.from({ length: Math.ceil(scale / step) }, (_, i) => i * step);
  const scrub = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    seek(clamp((e.clientX - box.left) / box.width * scale, total));
  };
  useEffect(() => {
    const el = scroller.current;
    if (!el || !playing) return;
    const x = time / scale * el.scrollWidth;
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth) el.scrollLeft = x - el.clientWidth / 4;
  }, [time, playing, scale]);
  const rows = useMemo(() => (Object.keys(lanes) as Lane[]).map(lane => ({ lane, ...stackBlocks(tracks[lane]) })), [tracks]);
  return <div className="te-tracks">
    <div className="te-names">
      <div>轨道</div>
      {rows.map(({lane,rows}) => <div key={lane} data-lane={lane} style={{ height: rows * 48 }}>
        {lane === 'video' ? <Film /> : lane === 'audio' ? <Music2 /> : <Captions />}{lanes[lane]}
      </div>)}
    </div>
    <div className="te-scroll" ref={scroller}>
      <div className="te-grid" style={{ width: zoom * 100 + '%' }}>
        <div className="te-scale" onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); scrub(e); }}
          onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) scrub(e); }}>
          {ticks.map(t => <span key={t} style={{ left: percent(t) }}>{clock(t, step < 1)}</span>)}
          <i className="te-handle" style={{ left: percent(time) }} />
        </div>
        {rows.map(({ lane, items, rows }) => (
          <div className="te-track" data-lane={lane} key={lane} style={{ height: rows * 48 }}
            onPointerDown={e => { if (e.target === e.currentTarget) scrub(e); }}>
            {!items.length && <small>尚无{lanes[lane]}</small>}
            {items.map(b => <button key={b.id} title={[b.title,b.subtitle].filter(Boolean).join(' · ')}
              className="te-block" aria-pressed={selected.lane === lane && selected.index === b.index}
              style={{ left: 'min(' + percent(b.start) + ', 100% - 12px)', width: percent(b.end - b.start), top: b.line * 48 + 4 }}
              onClick={() => { pick({lane, index:b.index}); seek(b.start); }}>
              <b>{b.title}</b>{b.subtitle && <span>{b.subtitle}</span>}
            </button>)}
          </div>
        ))}
        <i className="te-head" style={{ left: percent(time) }} />
      </div>
    </div>
  </div>;
}

function NumberField({ label, value, onChange, optional = false, unit = '秒', hint = '' }: {
  label: string; value?: number; onChange: (value: number | undefined) => void; unit?: string; optional?: boolean; hint?: string;
}) {
  return <label>{label}<span className="te-number">
    <input type="number" step="any" aria-label={label} placeholder={hint} value={Number.isFinite(value) ? value : ''}
      onChange={e => onChange(!e.target.value && optional && !e.target.validity.badInput ? undefined : e.target.valueAsNumber)} />
    <small>{unit}</small></span></label>;
}

function Choice<T extends string>({ label, value, options, change }: {
  label: string; value: T; options: Record<T,string>; change: (value: T) => void;
}) {
  return <label>{label}<select data-no-custom-select="" aria-label={label} value={value} onChange={e => change(e.target.value as T)}>
    {Object.entries(options).map(([k,v]) => <option key={k} value={k}>{String(v)}</option>)}
  </select></label>;
}

function Inspector({ spec, selected, pick, update, tracks, disabled }: {
  spec: TimelineSpec; selected: Selection; pick: (value: Selection) => void; update: (patch: Partial<TimelineSpec>) => void;
  tracks: Record<Lane, Block[]>; disabled: boolean;
}) {
  const { lane, index } = selected;
  const key = lane === 'video' ? 'clips' : lane === 'audio' ? 'audioTracks' : 'captions';
  const list = spec[key] || [];
  const item = list[index];
  if (!item) return <aside className="te-inspector"><h3>属性</h3><p>选择时间线中的片段、音轨或字幕以编辑属性。</p></aside>;
  function patch(fields: Partial<TimelineCaption> | Partial<TimelineClip> | Partial<TimelineAudioTrack>) {
    update({ [key]: list.map((it, i) => i === index ? { ...it, ...fields } : it) });
  }
  const move = (to: number) => {
    const clips = [...spec.clips];
    [clips[index], clips[to]] = [clips[to], clips[index]];
    update({ clips });
    pick({ lane, index: to });
  };
  const remove = () => {
    update({ [key]: list.filter((_, i) => i !== index) });
    pick({lane,index:Math.max(0,index - 1)});
  };
  const caption = lane === 'caption' ? spec.captions[index] : null;
  const video = lane === 'video' ? spec.clips[index] : null;
  const audio = lane === 'audio' ? spec.audioTracks[index] : null;
  const mix = video || audio;
  return <aside className="te-inspector">
    <div className="te-section"><h3>{lanes[lane]}属性 · {index + 1}</h3>
      <button className="te-remove" disabled={disabled} onClick={remove} aria-label={'删除' + lanes[lane]}><Trash2 />删除</button>
    </div>
    <fieldset disabled={disabled} className="te-fields">
      {caption && <>
        {(['text','secondaryText'] as const).map(field => {
          const text = caption[field] || '';
          return <label className="te-wide" key={field}>{field === 'text' ? '主文案' : '副行文案（可选）'}
            <small>{[...text].length} / 300</small>
            <textarea rows={2} aria-label={field === 'text' ? '主文案' : '副行文案'} value={text}
              aria-invalid={[...text.trim()].length > 300 || (field === 'text' && !text.trim())}
              onChange={e => patch({[field]:e.target.value})} />
          </label>;
        })}
        <NumberField label="开始时间" value={caption.startSec} onChange={startSec => patch({startSec})} />
        <NumberField label="结束时间" value={caption.endSec} onChange={endSec => patch({endSec})} />
        <Choice label="位置" value={caption.position || 'bottom'} options={positions} change={position => patch({position})} />
        <Choice label="样式" value={caption.style || 'standard'} options={styles} change={style => patch({style})} />
      </>}
      {mix && <div className="te-wide te-source" title={tracks[lane][index].title}>{tracks[lane][index].title}</div>}
      {video && <>
        <button disabled={!index} onClick={() => move(index-1)}><ChevronLeft />左移</button>
        <button disabled={index === list.length-1} onClick={() => move(index+1)}>右移<ChevronRight /></button>
        <NumberField label="入点" value={video.inSec} onChange={inSec => patch({inSec})} />
        <NumberField label="出点" optional hint="片尾" value={video.outSec} onChange={outSec => patch({outSec})} />
        <small className="te-wide">负数从片尾倒数，出点留空剪至片尾。</small>
      </>}
      {audio && <>
        <Choice label="音轨类型" options={roles} value={audio.role} change={role => patch({role})} />
        <NumberField label="成片起点" value={audio.startTime} onChange={startTime => patch({startTime})} />
        <NumberField label="源入点" value={audio.sourceStartSec ?? 0} onChange={sourceStartSec => patch({sourceStartSec})} />
        <NumberField label="源出点" optional hint="片尾" value={audio.sourceEndSec} onChange={sourceEndSec => patch({sourceEndSec})} />
      </>}
      {mix && <>
        <div className="te-wide">
          <NumberField label="音量" unit="倍" value={mix.decibel != null && mix.volume !== 0 ? round(10 ** (mix.decibel / 20)) : mix.volume}
            onChange={volume => patch({volume, decibel:undefined})} />
        </div>
        <NumberField label="淡入" optional hint="0" value={mix.fadeInSec} onChange={fadeInSec => patch({fadeInSec})} />
        <NumberField label="淡出" optional hint="0" value={mix.fadeOutSec} onChange={fadeOutSec => patch({fadeOutSec})} />
      </>}
    </fieldset>
  </aside>;
}

export default function TimelineEditorModal({ session, onClose }: { session: TimelineSession; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const sources = useMemo(() => new Map(session.sources.map(s => [s.id, s])), [session]);
  const [state, setState] = useState(session.read);
  const [draft, setDraft] = useState(session.project.timelineSpec);
  const [selected, pick] = useState<Selection>({lane:'video',index:0});
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const [working, setWorking] = useState<'save' | 'export' | 'transcribe' | null>(null);
  const analysis = useRef<AbortController | null>(null);
  const selectedClip = selected.lane === 'video' ? draft.clips[selected.index] : undefined;
  const [dirty, setDirty] = useState(false);
  const metadata = useMetadata(draft, sources);
  const { spec, map, error, total, pending } = useMemo(() => prepareTimeline(draft, sources, metadata), [draft, sources, metadata]);
  const outputSec = clamp(time, total);
  const busy = working === 'export' || !!state?.busy;
  const disabled = !state || !!state.blocked || busy || !!working;
  const frameSize = draft.width || draft.height ? [draft.width, draft.height].join('x') : '';

  useLayoutEffect(() => {
    const el = dialog.current;
    const root = el.closest<HTMLElement>('.infinite-canvas-root');
    root.dataset.timelineEditor = '1';
    el.showModal();
    const timer = window.setInterval(() => {
      const live = session.read();
      if (!live) { onClose(); return; }
      setState(old => old && old.revision === live.revision && old.status === live.status
        && old.blocked === live.blocked && old.busy === live.busy ? old : live);
    }, 500);
    return () => { analysis.current?.abort(); clearInterval(timer); el.close(); delete root.dataset.timelineEditor; };
  }, [session, onClose]);
  function close() {
    if (working || !dirty || window.confirm('放弃尚未保存的时间线修改？')) onClose();
  }
  function update(fields: Partial<TimelineSpec>) {
    if (disabled) return;
    setPlaying(false);
    setDraft(prev => ({ ...prev, ...fields }));
    setDirty(true);
    setFailure('');
    setNotice('');
  }
  function seek(sec: number) { setPlaying(false); setTime(clamp(sec, total)); }
  function add(kind: 'video' | 'audio', id: string) {
    if (!id) return;
    if (kind === 'video') {
      pick({lane:kind,index:draft.clips.length});
      update({clips:[...draft.clips,{clipId:uuid(),sourceNodeId:id,inSec:0,volume:1}]});
      setTime(total);
    } else {
      pick({lane:kind,index:draft.audioTracks.length});
      update({audioTracks:[...draft.audioTracks,{trackId:uuid(),sourceNodeId:id,role:'bgm',startTime:round(outputSec),sourceStartSec:0,volume:1}]});
    }
  }
  function addCaption() {
    const startSec = round(outputSec);
    const endSec = round(Math.min(startSec + 2, total));
    const captions = draft.captions || [];
    setTime(startSec);
    pick({lane:'caption',index:captions.length});
    update({captions:[...captions,{id:uuid(),text:'新字幕',startSec,endSec,style:'standard',position:'bottom'}]});
  }
  async function autoCaptions() {
    const live = session.read();
    if (disabled || !live || live.blocked || live.busy || !spec || !total || analysis.current) return;
    if (dirty) { setNotice('请先保存工程，再生成自动字幕。'); return; }
    const controller = new AbortController();
    analysis.current = controller;
    setWorking('transcribe');
    setPlaying(false);
    setFailure('');
    setNotice('正在分析视频原声…');
    try {
      const expectedVideoDigest = computeTimelineExportDigest({ ...spec, audioTracks: [] },
        spec.clips.map(c => sources.get(c.sourceNodeId)!.url));
      const endpoint = '/api/canvases/' + encodeURIComponent(session.canvasId)
        + '/timelines/' + encodeURIComponent(session.project.id) + '/transcribe';
      const response = await fetch(endpoint, {
        method: 'POST', credentials: 'same-origin', signal: controller.signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRevision: live.revision, expectedVideoDigest, clipId: selectedClip?.clipId }),
      });
      const result = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok && !(response.status === 503 && result.configured === false)) {
        setNotice(result.error || '自动字幕暂不可用，请稍后重试。');
        return;
      }
      const now = session.read();
      if (!now || now.blocked || now.busy || now.revision !== live.revision || result.revision !== live.revision) {
        setNotice('工程状态已变化，未添加字幕，请重新打开时间线。');
        return;
      }
      const quiet = !result.loudness.hasAudioStream ? '视频没有音轨。' : !result.loudness.hasSignal ? '该片段无明显声音。' : '';
      if (!result.configured) { setNotice(quiet + '尚未配置 ASR 转写服务，可手动添加字幕。'); return; }
      if (!result.hasSpeech) { setNotice(quiet || '未检测到对白，可能是音乐或环境声。'); return; }
      const existing = draft.captions || [];
      const added = normalizeTimelineCaptions(result.captions)
        .filter(c => !existing.some(old => old.text === c.text && old.startSec === c.startSec && old.endSec === c.endSec))
        .map(c => ({ ...c, id: uuid() }));
      if (!added.length) { setNotice('字幕已在草稿中。'); return; }
      update({ captions: [...existing, ...added] });
      pick({ lane: 'caption', index: existing.length });
      seek(added[0].startSec);
      setNotice('已添加 ' + added.length + ' 条字幕草稿，请校对后保存工程。');
    } catch {
      if (!controller.signal.aborted) setNotice('自动字幕暂不可用，可继续手动添加字幕。');
    } finally {
      analysis.current = null;
      setWorking(null);
    }
  }
  async function save(render: boolean) {
    if (!spec || disabled) return;
    setWorking(render ? 'export' : 'save');
    setPlaying(false);
    setNotice('');
    setFailure('');
    try {
      const value = normalizeTimelineSpec(draft);
      await session.save(value, render);
      if (selected.lane === 'caption') {
        const id = draft.captions?.[selected.index]?.id;
        if (id) pick({lane:'caption',index:value.captions.findIndex(c => c.id === id)});
      }
      setDraft(value);
      setDirty(false);
      setNotice(render ? '已保存并导出成片' : '工程已保存');
    } catch (e) {
      setFailure((e as Error).message || '操作失败，请重试。');
    } finally {
      setState(session.read());
      setWorking(null);
    }
  }
  const tracks = useMemo(() => ({
    video:draft.clips.map((c,i) => {
      const row = map[i];
      return { id:c.clipId, title:sources.get(c.sourceNodeId)?.title || c.sourceNodeId,
        start:row?.outputStartSec ?? i / draft.clips.length, end:row?.outputEndSec ?? (i+1)/draft.clips.length,
        subtitle:row ? round(row.sourceInSec) + ' – ' + round(row.sourceOutSec) + ' s' : '检查素材与入出点' };
    }),
    audio:draft.audioTracks.map(t => {
      const url = audioSource(t, sources);
      const length = metadata.get(url)?.duration || 0;
      return {id:t.trackId,title:sources.get(t.sourceNodeId)?.title || url?.split('/').pop() || t.sourceNodeId,
        subtitle:roles[t.role],start:t.startTime,end:t.startTime+Math.min(t.sourceEndSec ?? length,length)-(t.sourceStartSec ?? 0)};
    }),
    caption:(draft.captions || []).map(c => ({id:c.id,title:c.text || '未填写',start:c.startSec,end:c.endSec})),
  }), [draft, sources, metadata, map]);
  const message = state?.blocked || failure || error;
  return <dialog ref={dialog} className="dg-timeline" aria-label="编辑时间线"
    onCancel={e => {e.preventDefault();close();}} onKeyDown={e => e.stopPropagation()} onKeyUp={e => e.stopPropagation()}
    onPaste={e => e.stopPropagation()} onWheel={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}
    onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    <header>
      <span className="te-mark"><Clapperboard /></span>
      <h2 title={session.project.title}>{session.project.title}</h2>
      <span className="te-rev">v{state?.revision}</span>
      <span className="te-state" data-ok={!dirty && state?.status === '已同步'}>{dirty ? '未保存' : state?.status}</span>
      <time>{clock(total)}</time>
      <div className="te-settings">
        <select data-no-custom-select="" aria-label="输出画幅" disabled={disabled} value={frameSize} onChange={e => {
          const [width,height] = e.target.value ? e.target.value.split('x').map(Number) : [];
          update({ width, height });
        }}>
          {!(frameSize in presets) && <option value={frameSize}>{frameSize}</option>}
          {Object.entries(presets).map(([id, title]) => <option key={id} value={id}>{title}</option>)}
        </select>
        <select data-no-custom-select="" aria-label="帧率" disabled={disabled} value={draft.fps} onChange={e => update({fps:Number(e.target.value)})}>
          {[...new Set([24,30,draft.fps])].map(fps => <option key={fps} value={fps}>{fps} fps</option>)}
        </select>
        <label><input type="checkbox" checked={draft.keepVideoAudio} disabled={disabled}
          onChange={e => update({keepVideoAudio:e.target.checked})} />保留原声</label>
      </div>
      <button aria-label="关闭" className="te-icon" onClick={close}><X /></button>
    </header>
    <div className="te-workspace">
      <main>
        <Preview spec={draft} sources={sources} map={map} time={outputSec} playing={playing} metadata={metadata}
          setPlaying={setPlaying} setTime={setTime} onError={setFailure} />
        <div className="te-controls">
          <time>{clock(outputSec)} <span>/ {clock(total)}</span></time>
          <div>
            <button aria-label="上一段" disabled={!total} onClick={() => seek(map.filter(r => r.outputStartSec < outputSec - 0.01).at(-1)?.outputStartSec || 0)}><SkipBack /></button>
            <button className="te-play" aria-label={playing ? '暂停' : '播放'} disabled={!total}
              onClick={() => { if (outputSec >= total) setTime(0); setPlaying(!playing); }}>{playing ? <Pause /> : <Play />}</button>
            <button aria-label="下一段" disabled={!total} onClick={() => seek(map.find(r => r.outputStartSec > outputSec)?.outputStartSec ?? total)}><SkipForward /></button>
          </div>
          <div className="te-zoom">
            <button aria-label="缩小时间线" disabled={zoom <= 1} onClick={() => setZoom(zoom / 2)}><Minus /></button>
            {zoom}×
            <button aria-label="放大时间线" disabled={zoom >= 8} onClick={() => setZoom(zoom * 2)}><Plus /></button>
          </div>
        </div>
        <div className="te-add">
          {(['video','audio'] as const).map(kind => {
            const options = session.sources.filter(s => s.kind === kind);
            return <label key={kind}><Plus />{lanes[kind]}
              <select data-no-custom-select="" disabled={disabled || !options.length} value="" aria-label={'追加' + lanes[kind]} onChange={e => add(kind,e.target.value)}>
                <option disabled value="">{options.length ? '选择' + lanes[kind] + '素材' : '无可用素材'}</option>
                {options.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
              </select>
            </label>;
          })}
          <button disabled={disabled || outputSec + 0.001 >= total} title="在播放头处新增字幕" onClick={addCaption}><Plus />新增字幕</button>
          {working === 'transcribe'
            ? <button onClick={() => { analysis.current?.abort(); setNotice('已取消转写。'); }}><X />取消转写</button>
            : <button disabled={disabled || !spec || !total} title={dirty ? '请先保存工程' : '转写已保存的视频原声，仅追加字幕草稿'}
                onClick={autoCaptions}><AudioLines />自动字幕 · {selectedClip ? '片段 ' + (selected.index + 1) : '全部'}</button>}
        </div>
        <Tracks tracks={tracks} total={total} time={outputSec} selected={selected} pick={pick}
          seek={seek} zoom={zoom} playing={playing} />
      </main>
      <Inspector spec={draft} selected={selected} pick={pick} update={update} tracks={tracks} disabled={disabled} />
    </div>
    <footer>
      <span role="status" data-error={!!message}>{state?.blocked && <LockKeyhole />}{message || (busy ? '正在导出成片，当前只读。' :
        pending ? '正在读取素材时长…' : notice || (dirty ? '工程有未保存的修改' : '保存工程不会自动导出'))}</span>
      <button disabled={disabled || !spec} onClick={() => save(false)}><Save />{working === 'save' ? '保存中…' : '保存工程'}</button>
      <button className="te-primary" disabled={disabled || !spec || !total} onClick={() => save(true)}>
        <ArrowDownToLine />{busy ? '导出中…' : '保存并导出成片'}
      </button>
    </footer>
  </dialog>;
}
