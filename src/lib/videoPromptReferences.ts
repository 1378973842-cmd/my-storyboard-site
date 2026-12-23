import type { VideoCapability } from './videoModelCapabilities';

type Syntax = NonNullable<VideoCapability['mentionSyntax']>;
type Kind = 'image' | 'video' | 'audio';
type Media = { url: string; kind?: string };
type Source = { id: string; type?: string; imageId?: string; refs?: Media[] };
type Entry = {
  nodeId: string;
  sourceId: string;
  kind: Kind;
  index: number;
  ref: Media;
  token: string;
  label: string;
  ambiguous: boolean;
};

const english = { image: '@Image', video: '@Video', audio: '@Audio' };
const chinese = { image: '图', video: '视频', audio: '音频' };
const legacyPattern = /@(Image|Video|Audio)[ \t]*(\d+)(?![\dA-Za-z_])/gi;
const multiple = '同一节点包含多个素材，无法无歧义绑定，请将所需素材作为独立节点连接';
const missing = '引用失效，请检查素材是否存在、已启用、已连线且有可用产物';

function sourceNodeId(src: Source) {
  if (src.imageId) return src.imageId;
  const id = src.id;
  // Only these synthetic source formats have a defined parent. Never truncate arbitrary IDs.
  if (src.type === 'loopImage') return '';
  if (!src.type || src.type === 'generatedImage' || src.type === 'image') {
    return /^(.+):(?:preview|img:\d+)$/.exec(id)?.[1] ?? id;
  }
  return id;
}

export function buildVideoReferenceIndex(sources: Source[], classify: (ref: Media) => string) {
  const entries: Entry[] = [];
  const byId = new Map<string, Entry>();
  const byKind: Record<Kind, Entry[]> = { image: [], video: [], audio: [] };
  for (const src of sources) {
    const nodeId = sourceNodeId(src);
    for (const ref of src.refs || []) {
      if (!ref.url?.trim()) continue;
      const kind = classify(ref);
      if (kind !== 'image' && kind !== 'video' && kind !== 'audio') continue;
      const prior = nodeId && byId.get(nodeId);
      if (prior && prior.kind === kind && prior.ref.url === ref.url && !/:img:\d+$/.test(src.id)) continue;
      const index = byKind[kind].length + 1;
      const entry: Entry = {
        nodeId, kind, index, ref, sourceId: src.id, ambiguous: !nodeId || Boolean(prior),
        label: '参考' + chinese[kind] + index, token: english[kind] + index,
      };
      if (prior) prior.ambiguous = true;
      else if (nodeId) byId.set(nodeId, entry);
      entries.push(entry);
      byKind[kind].push(entry);
    }
  }
  return { entries, byId, byKind };
}
type Index = ReturnType<typeof buildVideoReferenceIndex>;

// Bind legacy ordinals once. Keep that binding in the editor until the source text changes.
export function bindLegacyVideoPrompt(text: string, refs: Index) {
  return text.replace(legacyPattern, (raw, type: string, n: string) => {
    const entry = refs.byKind[type.toLowerCase() as Kind][Number(n) - 1];
    return entry?.nodeId ? '{{' + entry.nodeId + '}}' : raw;
  });
}

export function videoPromptParts(bound: string, refs: Index) {
  const parts: { text: string; entry?: Entry; error?: string; id?: string }[] = [];
  let pos = 0;
  for (const match of bound.matchAll(/\{\{\s*([^{}]+?)\s*\}\}|@(?:Image|Video|Audio)[ \t]*\d+(?![\dA-Za-z_])/gi)) {
    const start = match.index!;
    if (start > pos) parts.push({ text: bound.slice(pos, start) });
    const id = match[1]?.trim();
    const entry = id ? refs.byId.get(id) : undefined;
    parts.push({ text: match[0], id, entry, error: !entry ? missing : entry.ambiguous ? multiple : undefined });
    pos = start + match[0].length;
  }
  if (pos < bound.length) parts.push({ text: bound.slice(pos) });
  return parts;
}

export function compileVideoPrompt(bound: string, refs: Index, syntax: Syntax) {
  return videoPromptParts(bound, refs).map(({ text, entry, error }) => {
    if (error) throw new Error(text + ' ' + error);
    if (!entry) return text;
    return syntax === 'seedance' ? entry.token : chinese[entry.kind] + entry.index;
  }).join('').trim();
}
