import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mediaDeadline, runFfmpegTask, runMediaProcess } from '../features/canvas-agent/server/mediaTaskQueue.js';
import { buildTimelineTimecodeMap, computeTimelineExportDigest, normalizeTimelineCaptions, type TimelineCaption } from '../lib/timelineSpec.js';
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

// astats 的 -inf 表示数字静音，用 null 表达。不能把 0 dB（满幅）当作静音。
export function probeAudioLoudness(filePath: string, signal?: AbortSignal, options: Interval = {}): Promise<AudioLoudnessInfo> {
  const input = inputArgs(filePath, options);
  return runFfmpegTask(async () => {
    const stream = await runMediaProcess(FFPROBE, ['-v', 'error', '-select_streams', 'a:0',
      '-show_entries', 'stream=index', '-of', 'csv=p=0', ...LOCAL_MEDIA_ARGS, filePath], 30_000, signal);
    if (!stream.trim()) return { hasAudioStream: false, hasSignal: false, meanVolumeDb: null, maxVolumeDb: null };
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
  return list.filter(w => text(w?.word) && validRange(w.start, w.end) && w.end <= duration)
    .map(w => ({ word: text(w.word), startSec: w.start, endSec: w.end })).sort(ordered);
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
  for (const item of raw) {
    if (!text(item?.text) || !validRange(item.start, item.end)) continue;
    const nested = parseWords(item.words, duration);
    const matched = nested.length ? nested : words.filter(w => {
      const middle = (w.startSec + w.endSec) / 2;
      return middle >= item.start && middle < item.end;
    });
    if (item.start >= duration || (item.end > duration && !matched.length)) continue;
    segments.push({ text: text(item.text), startSec: item.start, endSec: Math.min(duration, item.end),
      ...(matched.length ? { words: matched } : {}) });
  }
  if (!segments.length && words.length) {
    segments.push({ text: text(data.text) || words.map(w => w.word).join(' '),
      startSec: words[0].startSec, endSec: words.at(-1)!.endSec, words });
  }
  if (!segments.length && (text(data.text) || raw.length || (Array.isArray(data.words) && data.words.length))) return invalid();
  segments.sort(ordered);
  return { segments, wordLines: wordLines(segments), language: text(data.language) || undefined, hasSpeech: !!segments.length };
}

// 仅在真实词边界切时码。没有细粒度时间的长句分行共享原区间，绝不按字数插值。
export function buildCaptionsFromTranscript(segments: readonly TranscriptSegment[], { timeOffsetSec = 0 } = {}): TimelineCaption[] {
  if (!Number.isFinite(timeOffsetSec)) fail(400, '字幕时间偏移无效');
  const captions: TimelineCaption[] = [];
  function append(line: string, start: number, end: number) {
    const chars = [...line.trim()];
    while (chars.length) {
      let size = Math.min(chars.length, 300);
      if (chars.length > 300) {
        for (let i = size; i >= 150; i--) if (/[。！？；，,.!?\s]/u.test(chars[i - 1])) { size = i; break; }
      }
      const value = chars.splice(0, size).join('').trim();
      if (value) captions.push({ id: 'asr-' + (captions.length + 1), text: value,
        startSec: shiftedTime(start, timeOffsetSec), endSec: shiftedTime(end, timeOffsetSec) });
    }
  }
  for (const segment of segments) {
    const line = text(segment.text);
    if (!line || !validRange(segment.startSec, segment.endSec)) continue;
    const words = (segment.words || []).filter(w => text(w.word) && validRange(w.startSec, w.endSec)).sort(ordered);
    if (!words.length) { append(line, segment.startSec, segment.endSec); continue; }
    const end = words.at(-1)!.endSec;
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
        append(line.slice(start, offsets[i]), words[first].startSec, words[i - 1].endSec);
        first = i;
        start = offsets[i];
      }
    }
    append(line.slice(start), words[first].startSec, end);
  }
  return normalizeTimelineCaptions(captions);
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
    const { project, spec, videoList, baseline } = readTimelineSnapshot(request);
    const urls = videoList.map(v => v.sourceVideoPath);
    if (expectedRevision !== project.revision || (expectedVideoDigest !== undefined
      && expectedVideoDigest !== computeTimelineExportDigest({ ...spec, audioTracks: [] }, urls))) {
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
    if (rows.reduce((n, row) => n + row.durationSec, 0) > 300) fail(413, '单次转写最多 5 分钟，请选择较短的片段');
    const levels: { duration: number; level: AudioLoudnessInfo }[] = [];
    const segments: TranscriptSegment[] = [];
    let language: string | undefined;
    for (const row of rows) {
      const file = resolveUploadsMediaPath(projectRoot, urls[row.index], access);
      const interval = { startSec: row.sourceInSec, endSec: row.sourceOutSec };
      const level = await probeAudioLoudness(file, signal, interval);
      levels.push({ duration: row.durationSec, level });
      if (!transcribe || !level.hasSignal) continue;
      const wav = await wavSlice(file, interval, signal);
      verify();
      const parsed = parseVerboseTranscript(await transcribe(wav, signal), row.durationSec);
      language ||= parsed.language;
      // WAV 已按源入点切片，ASR 零点即剪入点。对齐导出的原声偏移和成片尾界。
      const offset = Math.max(0, row.outputStartSec + (spec.clips[row.index].audioOffsetSec || 0));
      const total = map.at(-1)!.outputEndSec;
      const shift = <T extends { startSec: number; endSec: number }>(item: T) => ({
        ...item, startSec: shiftedTime(item.startSec, offset), endSec: Math.min(total, shiftedTime(item.endSec, offset)),
      });
      for (const segment of parsed.segments) {
        const moved = shift(segment);
        if (moved.startSec >= moved.endSec) continue;
        if (segment.words) moved.words = segment.words.map(shift).filter(w => w.startSec < w.endSec);
        segments.push(moved);
      }
    }
    verify();
    segments.sort(ordered);
    return { revision: project.revision, configured: !!transcribe, language, segments, wordLines: wordLines(segments),
      hasSpeech: !!segments.length, loudness: combinedLevels(levels), captions: buildCaptionsFromTranscript(segments) };
  } catch (error) {
    access.signal?.throwIfAborted();
    if (signal.aborted) fail(504, '音频分析超时，请缩短片段后重试');
    throw error;
  }
}
