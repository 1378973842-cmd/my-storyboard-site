import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mediaDeadline, runFfmpegTask, runMediaProcess } from '../features/canvas-agent/server/mediaTaskQueue.js';
import { buildTimelineTimecodeMap, computeTimelineExportDigest, normalizeTimelineCaptions, timelineSourceUrl, type TimelineCaption } from '../lib/timelineSpec.js';
import { FFMPEG, FFPROBE, LOCAL_MEDIA_ARGS, probeTimelineDuration, resolveUploadsMediaPath } from './ffmpegMediaTools.js';
import { readTimelineSnapshot } from './timelineExport.js';

export type AudioLoudnessInfo = {
  hasAudioStream: boolean; hasSignal: boolean; meanVolumeDb: number | null; maxVolumeDb: number | null;
};
export type TranscriptWord = { word: string; startSec: number; endSec: number };
export type TranscriptSegment = { startSec: number; endSec: number; text: string; words?: TranscriptWord[] };
export type AudioTranscriptResult = {
  configured: boolean; language?: string; segments: TranscriptSegment[]; wordLines: string[];
  loudness: AudioLoudnessInfo; hasSpeech: boolean;
};
type Interval = { startSec?: number; endSec?: number };
function fail(status: number, message: string): never {
  throw Object.assign(new Error(message), { status });
}

function inputArgs(file: string, { startSec = 0, endSec }: Interval) {
  if (!Number.isFinite(startSec) || startSec < 0 || (endSec !== undefined && (!Number.isFinite(endSec) || endSec <= startSec))) {
    fail(400, '音频分析区间无效');
  }
  return [...LOCAL_MEDIA_ARGS, '-ss', String(startSec), ...(endSec === undefined ? [] : ['-t', String(endSec - startSec)]), '-i', file];
}

// 调用方持有 FFmpeg 队列名额。单文件检视一次读取时长和音轨，避免重复启动 ffprobe。
async function probeStream(file: string, signal?: AbortSignal) {
  const info = JSON.parse(await runMediaProcess(FFPROBE, ['-v', 'error', '-select_streams', 'a:0',
    '-show_entries', 'stream=index:format=duration', '-of', 'json', ...LOCAL_MEDIA_ARGS, file], 30_000, signal));
  return { duration: Number(info.format?.duration), hasAudioStream: !!info.streams?.length };
}

// astats 的 -inf 表示数字静音，用 null 表达。不能把 0 dB（满幅）当作静音。
export function probeAudioLoudness(filePath: string, signal?: AbortSignal, options: Interval = {},
  stream?: Awaited<ReturnType<typeof probeStream>>): Promise<AudioLoudnessInfo> {
  const input = inputArgs(filePath, options);
  return runFfmpegTask(async () => {
    const info = stream ?? await probeStream(filePath, signal);
    if (!info.hasAudioStream) return { hasAudioStream: false, hasSignal: false, meanVolumeDb: null, maxVolumeDb: null };
    const log = await runMediaProcess(FFMPEG, ['-nostdin', '-hide_banner', '-nostats', ...input,
      '-map', '0:a:0', '-af', 'astats=measure_perchannel=none:measure_overall=Peak_level+RMS_level',
      '-f', 'null', '-'], 60_000, signal, undefined, 'stderr');
    const level = (name: string) => {
      const raw = log.match(new RegExp(String.raw`\[Parsed_astats_[^\]]+\]\s+` + name + String.raw` level dB:\s*(\S+)`))?.[1];
      if (raw === '-inf' || (!raw && /Output file is empty|nothing was encoded/i.test(log))) return null;
      if (!Number.isFinite(Number(raw))) fail(422, '无法读取音频响度');
      return Number(raw);
    };
    const meanVolumeDb = level('RMS'), maxVolumeDb = level('Peak');
    return { hasAudioStream: true, hasSignal: maxVolumeDb !== null, meanVolumeDb, maxVolumeDb };
  }, { signal });
}

function validRange(start: number, end: number) {
  return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start;
}
function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}
const ordered = (a: { startSec: number }, b: { startSec: number }) => a.startSec - b.startSec;
// 只消除秒数相加的浮点尾差，不把转写精度强制改为毫秒。
function shiftedTime(time: number, offset: number) {
  const sum = time + offset, rounded = Number(sum.toFixed(9));
  return Math.abs(sum - rounded) <= Number.EPSILON * Math.abs(sum) * 4 ? rounded : sum;
}
function parseWords(list: unknown, duration: number): TranscriptWord[] {
  if (!Array.isArray(list)) return [];
  // ASR 末词可能略超切片，裁到实际边界后仍须有正时长。
  return list.filter(w => text(w?.word) && Number.isFinite(w.start) && Number.isFinite(w.end)
      && w.start >= -1e-6 && w.start < duration + 1e-6 && w.end <= duration + 0.15)
    .map(w => ({ word: text(w.word), startSec: Math.max(0, w.start), endSec: Math.min(duration, w.end) }))
    .filter(w => validRange(w.startSec, w.endSec)).sort(ordered);
}

function wordLines(segments: TranscriptSegment[]) {
  return segments.flatMap(s => s.words?.length
    ? [s.words.map(w => w.word + '@' + w.startSec + '-' + w.endSec).join(' ')] : []);
}

/** OpenAI 的词表可在顶层，也可按句返回。不从纯文本或句长推算词时间。 */
export function parseVerboseTranscript(payload: unknown, duration = Infinity) {
  const data = payload as { language?: unknown; text?: unknown; words?: unknown; segments?: unknown };
  const invalid = () => fail(502, '转写服务未返回有效的时间戳');
  if (!Array.isArray(data?.segments) && !Array.isArray(data?.words)) return invalid();
  const words = parseWords(data.words, duration);
  const raw = Array.isArray(data.segments) ? data.segments : [];
  const segments: TranscriptSegment[] = [];
  // 闭区间的公共端点只归前句，避免下一句再次使用同一尾词的起点。
  const assigned = new Set<TranscriptWord>();
  const sentences = raw.filter(item => text(item?.text) && validRange(item.start, item.end) && item.start < duration)
    .sort((a, b) => a.start - b.start);
  for (const item of sentences) {
    const nested = parseWords(item.words, duration);
    const matched = nested.length ? nested : words.filter(w => {
      const middle = (w.startSec + w.endSec) / 2;
      return middle >= item.start - 1e-6 && middle <= item.end + 1e-6 && !assigned.has(w);
    });
    if (item.end > duration + 0.25 && !matched.length) continue;
    if (!nested.length) matched.forEach(w => assigned.add(w));
    segments.push({ text: text(item.text), startSec: item.start, endSec: Math.min(duration, item.end),
      ...(matched.length ? { words: matched } : {}) });
  }
  if (!segments.length && words.length) {
    segments.push({ text: text(data.text) || words.map(w => w.word).join(' '),
      startSec: words[0].startSec, endSec: words.at(-1)!.endSec, words });
  }
  if (!segments.length && (text(data.text) || raw.length || (Array.isArray(data.words) && data.words.length))) return invalid();
  return { segments, wordLines: wordLines(segments), language: text(data.language) || undefined, hasSpeech: !!segments.length };
}

// 仅在真实词边界切时码。没有细粒度时间的长句分行共享原区间，绝不按字数插值。
export function buildCaptionsFromTranscript(segments: readonly TranscriptSegment[], { timeOffsetSec = 0 } = {}): TimelineCaption[] {
  if (!Number.isFinite(timeOffsetSec)) fail(400, '字幕时间偏移无效');
  const captions: TimelineCaption[] = [];
  // 零偏移保留已钳制的精确边界，避免把 1.2 - 1.0 再向上舍入为 0.2。
  const shift = (t: number) => timeOffsetSec === 0 ? t : shiftedTime(t, timeOffsetSec);
  function append(line: string, start: number, end: number) {
    const chars = [...line.trim()];
    while (chars.length) {
      let size = Math.min(chars.length, 300);
      if (chars.length > 300) {
        for (let i = size; i >= 150; i--) if (/[。！？；，,.!?\s]/u.test(chars[i - 1])) { size = i; break; }
      }
      const value = chars.splice(0, size).join('').trim();
      if (value) captions.push({ id: 'asr-' + (captions.length + 1), text: value,
        startSec: shift(start), endSec: shift(end) });
    }
  }
  for (const segment of segments) {
    const line = text(segment.text);
    if (!line || !validRange(segment.startSec, segment.endSec)) continue;
    const words = (segment.words || []).filter(w => text(w.word) && validRange(w.startSec, w.endSec)
      && w.startSec < segment.endSec && w.endSec > segment.startSec).sort(ordered);
    if (!words.length) { append(line, segment.startSec, segment.endSec); continue; }
    // 句末已受切片和成片上限约束，末词之后最多留 250ms 阅读时间。
    const end = Math.min(segment.endSec, shiftedTime(words.at(-1)!.endSec, 0.25));
    if ([...line].length <= 300) { append(line, words[0].startSec, end); continue; }
    // 用原文中的词起点保留标点、空格和大小写。无法对齐时保留整句首尾。
    let cursor = 0;
    const offsets = words.map(w => {
      const index = line.indexOf(w.word.trim(), cursor);
      cursor = index + w.word.trim().length;
      return index;
    });
    if (offsets.includes(-1)) { append(line, words[0].startSec, end); continue; }
    let first = 0, start = 0;
    for (let i = 1; i < words.length; i++) {
      if ([...line.slice(start, offsets[i + 1])].length > 300 || /[。！？.!?]\s*$/u.test(line.slice(start, offsets[i]))) {
        append(line.slice(start, offsets[i]), words[first].startSec, Math.min(segment.endSec, words[i - 1].endSec));
        first = i;
        start = offsets[i];
      }
    }
    append(line.slice(start), words[first].startSec, end);
  }
  // 按实际字幕起点截尾。无词时码的长句可能分成多行，共用同一时间窗。
  const lines = normalizeTimelineCaptions(captions);
  let nextStart = Infinity;
  for (let i = lines.length - 1; i >= 0; i--) {
    const next = lines[i + 1];
    if (next && next.startSec > lines[i].startSec) nextStart = next.startSec;
    lines[i].endSec = Math.min(lines[i].endSec, nextStart);
  }
  return lines;
}

export type Transcriber = (wav: Blob, signal: AbortSignal) => Promise<unknown>;

/** 缺少独立配置时不启用，不继承聊天模型、地址或凭据。 */
export function createTranscriber(
  { ASR_API_KEY, ASR_BASE_URL, ASR_MODEL } = process.env, request: typeof fetch = fetch,
): Transcriber | null {
  const key = ASR_API_KEY?.trim(), base = ASR_BASE_URL?.trim(), model = ASR_MODEL?.trim();
  if (!key || !base || !model) return null;
  return async (wav, signal) => {
    signal.throwIfAborted();
    try {
      const url = new URL(base.replace(/\/+$/, '') + '/audio/transcriptions');
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) {
        throw new Error('转写服务地址无效');
      }
      const form = new FormData();
      form.append('file', wav, 'clip.wav');
      form.append('model', model);
      form.append('response_format', 'verbose_json');
      for (const unit of ['segment', 'word']) form.append('timestamp_granularities[]', unit);
      const response = await request(url, { method: 'POST', headers: { Authorization: 'Bearer ' + key },
        body: form, redirect: 'error', signal });
      if (!response.ok) throw new Error();
      return await response.json();
    } catch {
      signal.throwIfAborted();
      fail(502, '转写服务暂不可用，请稍后重试');
    }
  };
}

type TranscriptionRequest = Parameters<typeof readTimelineSnapshot>[0] & {
  clipId?: string; expectedVideoDigest?: string;
};

async function wavSlice(file: string, interval: Interval, signal: AbortSignal) {
  const dir = await mkdtemp(path.join(tmpdir(), 'dg-asr-'));
  try {
    const wav = path.join(dir, 'clip.wav');
    await runFfmpegTask(() => runMediaProcess(FFMPEG, ['-v', 'error', '-nostdin', ...inputArgs(file, interval),
      '-map', '0:a:0', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav], 60_000, signal), { signal });
    return new Blob([new Uint8Array(await readFile(wav, { signal }))], { type: 'audio/wav' });
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

const MAX_AUDIO_SECONDS = 300;
type MediaAnalysisOptions = Interval & { signal?: AbortSignal; timeoutMs?: number; transcribe?: boolean };

/** 切片零点对应源内起点或目标工程的剪入点。只有实测有信号才提取 WAV。 */
async function analyzeInterval(file: string, interval: Required<Interval>, signal: AbortSignal,
  transcribe: Transcriber | null, options: { offset: number; limit?: number; verify?: () => void;
    stream?: Awaited<ReturnType<typeof probeStream>> }) {
  const { offset, limit = Infinity, verify, stream } = options;
  const loudness = await probeAudioLoudness(file, signal, interval, stream);
  signal.throwIfAborted();
  const segments: TranscriptSegment[] = [];
  if (!transcribe || !loudness.hasSignal) return { loudness, segments };
  const wav = await wavSlice(file, interval, signal);
  signal.throwIfAborted();
  verify?.();
  // 适配器即使忽略取消信号也不能阻塞当前请求。原生 fetch 同时会终止上传。
  let cancel: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
  });
  let parsed: ReturnType<typeof parseVerboseTranscript>;
  try {
    const payload = await Promise.race([transcribe(wav, signal), cancelled]);
    signal.throwIfAborted();
    parsed = parseVerboseTranscript(payload, interval.endSec - interval.startSec);
  } catch (error) {
    signal.throwIfAborted();
    // 时间线请求沿用原始错误语义。独立检视可继续展示已测响度，但不能推断没有对白。
    if (!stream) throw error;
    throw Object.assign(new Error('转写服务未返回有效结果'), { status: 502, loudness });
  } finally {
    signal.removeEventListener('abort', cancel!);
  }
  const shift = <T extends { startSec: number; endSec: number }>(item: T) => ({
    ...item, startSec: shiftedTime(item.startSec, offset), endSec: Math.min(limit, shiftedTime(item.endSec, offset)),
  });
  for (const segment of parsed.segments) {
    const moved = shift(segment);
    if (moved.startSec >= moved.endSec) continue;
    if (segment.words) moved.words = segment.words.map(shift).filter(w => w.startSec < w.endSec);
    segments.push(moved);
  }
  return { loudness, segments, language: parsed.language };
}

function transcriptResult(configured: boolean, loudness: AudioLoudnessInfo, segments: TranscriptSegment[],
  language?: string): AudioTranscriptResult & { captions: TimelineCaption[] } {
  segments.sort(ordered);
  return { configured, loudness, language, segments, wordLines: wordLines(segments),
    hasSpeech: !!segments.length, captions: buildCaptionsFromTranscript(segments) };
}

/** 文件检视返回源视频绝对秒数。未给终点时最多分析前 300 秒，并明确告知是否截窗。 */
export async function transcribeMediaFile(filePath: string, options: MediaAnalysisOptions = {},
  transcriber = options.transcribe === false ? null : createTranscriber()) {
  const { startSec = 0, endSec, timeoutMs = 180_000 } = options;
  if (!Number.isFinite(startSec) || startSec < 0 || (endSec !== undefined && !validRange(startSec, endSec))) {
    fail(400, '音频分析区间无效');
  }
  if (endSec !== undefined && endSec - startSec > MAX_AUDIO_SECONDS) fail(413, '单次音频分析最多 300 秒');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) fail(400, '音频分析超时参数无效');
  const signal = mediaDeadline(options.signal, timeoutMs);
  try {
    signal.throwIfAborted();
    // 不信任画布节点上可能过期的 duration，避免把越过文件末尾的秒数交给模型。
    const stream = await runFfmpegTask(() => probeStream(filePath, signal), { signal });
    const { duration } = stream;
    if (!Number.isFinite(duration) || duration <= 0) fail(422, '无法读取媒体时长');
    if (startSec >= duration) fail(400, '音频分析起点超出媒体时长');
    const interval = { startSec, endSec: Math.min(duration, endSec ?? startSec + MAX_AUDIO_SECONDS) };
    const active = options.transcribe === false ? null : transcriber;
    const part = await analyzeInterval(filePath, interval, signal, active, { offset: startSec, stream });
    return { ...transcriptResult(!!active, part.loudness, part.segments, part.language), duration,
      audioWindow: { ...interval, limited: endSec === undefined && interval.endSec < duration } };
  } catch (error) {
    options.signal?.throwIfAborted();
    if (signal.aborted) fail(504, '音频分析超时，请缩短片段后重试');
    throw error;
  }
}

function combinedLevels(parts: { duration: number; level: AudioLoudnessInfo }[]): AudioLoudnessInfo {
  if (parts.length === 1) return parts[0].level;
  const peaks = parts.flatMap(p => p.level.maxVolumeDb === null ? [] : [p.level.maxVolumeDb]);
  // 按时间加权合并线性能量，无音轨区间按静音处理。
  const energy = parts.reduce((sum, { duration, level }) =>
    sum + (level.meanVolumeDb === null ? 0 : duration * 10 ** (level.meanVolumeDb / 10)), 0);
  const seconds = parts.reduce((sum, p) => sum + p.duration, 0);
  return { hasAudioStream: parts.some(p => p.level.hasAudioStream), hasSignal: !!peaks.length,
    meanVolumeDb: energy ? 10 * Math.log10(energy / seconds) : null, maxVolumeDb: peaks.length ? Math.max(...peaks) : null };
}

export async function transcribeCanvasTimeline(request: TranscriptionRequest, transcribe = createTranscriber()):
  Promise<AudioTranscriptResult & { captions: TimelineCaption[]; revision: number }> {
  const { projectRoot, access, expectedRevision, clipId, expectedVideoDigest } = request;
  const signal = mediaDeadline(access.signal, 180_000);
  if (!Number.isSafeInteger(expectedRevision) || (clipId !== undefined && !text(clipId))) fail(400, '请指定已保存的工程版本和有效片段');
  try {
    signal.throwIfAborted();
    // 与导出共用归属、锁、源文件及版本检查。请求体不能指定媒体路径。
    const { project, spec, videoList, baseline, nodes } = readTimelineSnapshot(request);
    // 与编辑器按剪入顺序核对当前节点 URL；净片只供画面，探测和转写仍读原片。
    const byId = new Map(nodes.map(node => [node.id, node]));
    const digestUrls = spec.clips.map(c => timelineSourceUrl(byId.get(c.sourceNodeId)));
    const urls = videoList.map(v => v.sourceVideoPath);
    if (expectedRevision !== project.revision || (expectedVideoDigest !== undefined
      && expectedVideoDigest !== computeTimelineExportDigest({ ...spec, audioTracks: [] }, digestUrls))) {
      fail(409, '工程或视频素材已变化，请重新打开时间线');
    }
    if (spec.clips.length > 64) fail(413, '单次分析的工程最多支持 64 个视频片段');
    if (clipId !== undefined && !spec.clips.some(c => c.clipId === clipId)) fail(404, '视频片段不存在');
    const verify = () => {
      signal.throwIfAborted();
      if (readTimelineSnapshot(request).baseline !== baseline) fail(409, '工程或源素材已变化，请重新打开时间线');
    };
    const durations = new Map<string, number>();
    for (const [i, clip] of spec.clips.entries()) {
      if (!durations.has(clip.sourceNodeId)) {
        durations.set(clip.sourceNodeId, await probeTimelineDuration(projectRoot, urls[i], { ...access, signal }));
      }
    }
    const map = buildTimelineTimecodeMap(spec, durations);
    const rows = map.filter(row => clipId === undefined || spec.clips[row.index].clipId === clipId);
    if (rows.reduce((n, row) => n + row.durationSec, 0) > MAX_AUDIO_SECONDS) fail(413, '单次转写最多 5 分钟，请选择较短的片段');
    const levels: { duration: number; level: AudioLoudnessInfo }[] = [];
    const segments: TranscriptSegment[] = [];
    let language: string | undefined;
    for (const row of rows) {
      const file = resolveUploadsMediaPath(projectRoot, urls[row.index], access);
      const interval = { startSec: row.sourceInSec, endSec: row.sourceOutSec };
      const offset = Math.max(0, row.outputStartSec + (spec.clips[row.index].audioOffsetSec || 0));
      const part = await analyzeInterval(file, interval, signal, transcribe, { offset, limit: map.at(-1)!.outputEndSec, verify });
      levels.push({ duration: row.durationSec, level: part.loudness });
      language ||= part.language;
      segments.push(...part.segments);
    }
    verify();
    return { revision: project.revision, ...transcriptResult(!!transcribe, combinedLevels(levels), segments, language) };
  } catch (error) {
    access.signal?.throwIfAborted();
    if (signal.aborted) fail(504, '音频分析超时，请缩短片段后重试');
    throw error;
  }
}
