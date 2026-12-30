import { useEffect, useState, type ReactNode } from 'react';
import { mediaOutputUrls, verifiedVideoUrl, videoPreviewInput, type DeliveredVersion } from '../core/effectLedger';
import type { CanvasNodeSnapshot } from '../types';

type LinkContext = {
  canvasId?: string;
  onLocateNode?: (id: string) => void;
  onDeliveryLink?: (id: string, label: string, href: string) => void;
  resolveMediaNodeId?: (href: string) => string | undefined;
};

/** 同一次面板渲染共用索引，只有遇到历史媒体链接才遍历产物。重复 URL 不猜归属。 */
export function mediaNodeResolver(nodes: readonly CanvasNodeSnapshot[]) {
  let index: Map<string, string> | undefined;
  return (href: string) => {
    if (!index) {
      index = new Map();
      for (const node of nodes) {
        for (const url of mediaOutputUrls(node)) {
          if (url.startsWith('/uploads/')) index.set(url, index.has(url) ? '' : node.id);
        }
      }
    }
    return index.get(href) || undefined;
  };
}

function renderLink(label: string, href: string, key: string, links: LinkContext): ReactNode {
  if (/[\u0000-\u0020\u007f\\]/.test(href)) return label;
  const canvas = /^canvas:\/\/([\w.-]+)\/([\w.:-]+)$/.exec(href);
  if (canvas && canvas[1] !== 'node' && canvas[1] !== links.canvasId) return label;
  const id = canvas?.[2] || (href.startsWith('/uploads/') && links.resolveMediaNodeId?.(href));
  if (id && links.onLocateNode) {
    if (canvas?.[1] === links.canvasId || !canvas) links.onDeliveryLink?.(id, label, href);
    return <button key={key} type="button" className="canvas-agent-user-inline-pill"
      title={`定位到「${label}」`} onClick={event => { event.stopPropagation(); links.onLocateNode?.(id); }}>
      <span className="canvas-agent-user-inline-pill-label">{label}</span>
    </button>;
  }
  if (!/^\/(?!\/)/.test(href) && !/^https:\/\/[^/]/i.test(href)) return label;
  try {
    const url = new URL(href, 'https://canvas.invalid');
    if (url.username || url.password) return label;
  } catch { return label; }
  return <a key={key} href={href} target="_blank" rel="noopener noreferrer">{label}</a>;
}

function renderInline(text: string, key: string, links: LinkContext): ReactNode[] {
  // 允许路径内成对的括号。流式正文尚未收齐链接时先显示标题，不露出半截路径。
  const tokens = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\[\]\n]+)\]\(/g;
  const result: ReactNode[] = [];
  let cursor = 0;
  for (let match; (match = tokens.exec(text)); ) {
    if (match.index > cursor) result.push(text.slice(cursor, match.index));
    const partKey = `${key}-${match.index}`;
    if (match[1]) result.push(<strong key={partKey}>{renderInline(match[1], partKey, links)}</strong>);
    else if (match[2]) result.push(<code key={partKey}>{match[2]}</code>);
    else {
      const start = tokens.lastIndex;
      let end = start, depth = 1;
      while (end < text.length && text[end] !== '\n' && depth) {
        if (text[end] === '(') depth++;
        if (text[end] === ')') depth--;
        end++;
      }
      result.push(depth ? match[3] : renderLink(match[3], text.slice(start, end - 1).trim(), partKey, links));
      tokens.lastIndex = end;
    }
    cursor = tokens.lastIndex;
  }
  if (cursor < text.length) result.push(text.slice(cursor));
  return result;
}

function isHr(line: string): boolean {
  return /^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/.test(line);
}

function headingOf(line: string): { level: 1 | 2 | 3 | 4; text: string } | null {
  const match = /^(#{1,4})[ \t]+(.+?)\s*$/.exec(line);
  if (!match) return null;
  const level = match[1].length as 1 | 2 | 3 | 4;
  return { level, text: match[2].replace(/\s+#+\s*$/, '') };
}

function isTableSep(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function tableCells(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
}

function listItem(line: string) {
  const match = /^([ \t]*)(?:[-*+]|(\d{1,9})[.)])[ \t]+(.+)$/.exec(line);
  if (!match) return null;
  return { ordered: !!match[2], start: Number(match[2]), indent: match[1].length, text: match[3] };
}

function Heading({ level, body }: { level: number; body: ReactNode }) {
  if (level === 1) return <h2>{body}</h2>;
  if (level === 2) return <h3>{body}</h3>;
  return <h4>{body}</h4>;
}

type PreviewInput = NonNullable<ReturnType<typeof videoPreviewInput>>;

export function InlineVideoCard({ url, label }: { url: string; label: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? null : (
    <video className="canvas-agent-inline-video" src={url} aria-label={label}
      controls playsInline preload="metadata" onError={() => setFailed(true)} />
  );
}

function VerifiedVideo({ input, label }: { input: PreviewInput; label: string }) {
  const [verified, setVerified] = useState<PreviewInput>();
  useEffect(() => {
    let disposed = false;
    void verifiedVideoUrl(input).then(src => { if (!disposed && src) setVerified(input); }).catch(() => { /* 仍可点胶囊定位 */ });
    return () => { disposed = true; };
  }, [input.output, input.config, input.receipt.output, input.receipt.config]);
  return verified?.output === input.output && verified.config === input.config
    ? <InlineVideoCard url={input.url} label={label} /> : null;
}

type DeliveryLinks = { versions: readonly DeliveredVersion[]; nodes: readonly CanvasNodeSnapshot[] };

// 只有最终正文传入 delivery，复用 Markdown 解析出的可定位链接，跳过代码块和未闭合链接。
export function AssistantMarkdown({ text, delivery, ...links }: { text: string; delivery?: DeliveryLinks } & LinkContext) {
  const previews = new Map<string, ReactNode>();
  if (delivery?.versions.length) {
    links.onDeliveryLink = (id, label, href) => {
      if (previews.has(id)) return;
      const version = delivery.versions.find(v => v.id === id);
      if (!version) return;
      const input = videoPreviewInput(delivery.nodes.find(node => node.id === id), version, delivery.nodes);
      if (!input || (href.startsWith('/uploads/') && href !== input.url)) return;
      // 当前产物或配置一变立即卸载旧播放器，异步比对期间只展示定位胶囊。
      previews.set(id, <VerifiedVideo key={id + ':' + version.output + ':' + version.config} input={input} label={label} />);
    };
  }
  const inlineNodes = (value: string, key: string) => renderInline(value, key, links);
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let index = 0;
  const push = (node: ReactNode) => {
    blocks.push(node);
    index += 1;
  };
  for (let cursor = 0; cursor < lines.length; cursor += 1) {
    const line = lines[cursor] ?? '';
    if (!line.trim()) continue;
    if (line.trim().startsWith('```')) {
      const body: string[] = [];
      cursor += 1;
      while (cursor < lines.length && !(lines[cursor] ?? '').trim().startsWith('```')) {
        body.push(lines[cursor] ?? '');
        cursor += 1;
      }
      push(<pre key={index}><code>{body.join('\n')}</code></pre>);
      continue;
    }
    if (isHr(line)) {
      push(<hr key={index} />);
      continue;
    }
    const heading = headingOf(line);
    if (heading) {
      push(<Heading key={index} level={heading.level} body={inlineNodes(heading.text, `h${index}`)} />);
      continue;
    }
    if (line.includes('|') && isTableSep(lines[cursor + 1] ?? '')) {
      const header = tableCells(line);
      const rows: string[][] = [];
      cursor += 2;
      while (cursor < lines.length && (lines[cursor] ?? '').includes('|') && (lines[cursor] ?? '').trim()) {
        rows.push(tableCells(lines[cursor] ?? ''));
        cursor += 1;
      }
      cursor -= 1;
      push(
        <table key={index}>
          <thead>
            <tr>{header.map((cell, cellIndex) => <th key={cellIndex}>{inlineNodes(cell, `th${index}-${cellIndex}`)}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, cellIndex) => <td key={cellIndex}>{inlineNodes(cell, `td${index}-${rowIndex}-${cellIndex}`)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    }
    if (line.trim().startsWith('>')) {
      const body: string[] = [];
      while (cursor < lines.length && (lines[cursor] ?? '').trim().startsWith('>')) {
        body.push((lines[cursor] ?? '').replace(/^[ \t]*>[ \t]?/, ''));
        cursor += 1;
      }
      cursor -= 1;
      push(<blockquote key={index}>{inlineNodes(body.join('\n'), `q${index}`)}</blockquote>);
      continue;
    }
    const item = listItem(line);
    if (item) {
      const items: { text: string; bullets: string[] }[] = [];
      const ordered = item.ordered;
      while (cursor < lines.length) {
        const next = listItem(lines[cursor] ?? '');
        if (!next) {
          if (!lines[cursor].trim()) { cursor += 1; continue; }
          break;
        }
        if (next.ordered === ordered) items.push({ text:next.text, bullets:[] });
        else if (ordered && next.indent > item.indent) items[items.length - 1].bullets.push(next.text);
        else break;
        cursor += 1;
      }
      cursor -= 1;
      const ListTag = ordered ? 'ol' : 'ul';
      push(
        <ListTag key={index} start={ordered && item.start !== 1 ? item.start : undefined}>
          {items.map(({text, bullets}, i) => <li key={i}>
            {inlineNodes(text, `li${index}-${i}`)}
            {bullets.length > 0 && <ul>{bullets.map((bullet, j) =>
              <li key={j}>{inlineNodes(bullet, `li${index}-${i}-${j}`)}</li>)}</ul>}
          </li>)}
        </ListTag>,
      );
      continue;
    }
    const body: string[] = [line];
    while (cursor + 1 < lines.length) {
      const next = lines[cursor + 1] ?? '';
      if (!next.trim() || next.trim().startsWith('```') || isHr(next) || headingOf(next) || listItem(next) || next.trim().startsWith('>')) break;
      if (next.includes('|') && isTableSep(lines[cursor + 2] ?? '')) break;
      body.push(next);
      cursor += 1;
    }
    push(<p key={index}>{inlineNodes(body.join('\n'), `p${index}`)}</p>);
  }
  if (previews.size) blocks.push(...previews.values());
  return <div className="canvas-agent-md">{blocks}</div>;
}
