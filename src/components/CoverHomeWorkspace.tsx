import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, ArrowUp, FileText, ImagePlus, LayoutGrid, Loader2, Plus, Sparkles, Video, X } from 'lucide-react';
import { useShellNavigation } from '../shell/ShellNavigation';
import { useAuthStore } from '../stores/authStore';
import { useStore } from '../store/useStore';
import {
  createAndOpenCanvas,
  fetchRecentCanvases,
  openExistingCanvas,
  type CanvasListItem,
} from '../lib/homeCanvasBridge';
import { agentPlaybooks } from '../features/canvas-agent/tools/skillRegistry';
import {
  AGENT_MODEL_OPTIONS,
  readStoredAgentModel,
  writeStoredAgentModel,
  type AgentModelId,
} from '../features/canvas-agent/core/agentModelOptions';
import {
  HOME_AGENT_LAUNCH_EVENT,
  setPendingHomeAgentLaunch,
  type HomeAgentAttachment,
  type HomeAgentScriptMention,
} from '../features/canvas-agent/core/homeAgentHandoff';
import { HomeCarouselStrip } from './HomeCarouselStrip';
import { DgSelect } from './DgSelect';
import { cn } from '../lib/utils';

const spring = { type: 'spring' as const, stiffness: 300, damping: 30 };

const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v', 'avi', 'mkv']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'svg']);
const SCRIPT_EXTS = new Set(['txt', 'md', 'docx', 'pdf']);

function extOfFile(file: File): string {
  return (file.name.match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
}

function isPsdFile(file: File): boolean {
  return (
    extOfFile(file) === 'psd'
    || file.type === 'image/vnd.adobe.photoshop'
    || file.type === 'image/x-photoshop'
  );
}

function isScriptDocFile(file: File): boolean {
  return SCRIPT_EXTS.has(extOfFile(file));
}

function isVideoFile(file: File): boolean {
  return file.type.startsWith('video/') || VIDEO_EXTS.has(extOfFile(file));
}

function isSupportedMediaFile(file: File): boolean {
  if (isPsdFile(file)) return false;
  return (
    file.type.startsWith('image/')
    || file.type.startsWith('video/')
    || IMAGE_EXTS.has(extOfFile(file))
    || VIDEO_EXTS.has(extOfFile(file))
  );
}

function isExternalFileDrag(dt: DataTransfer | null): boolean {
  if (!dt) return false;
  const types = [...(dt.types || [])];
  if (types.includes('Files') || types.includes('application/x-moz-file')) return true;
  return [...(dt.items || [])].some((item) => item?.kind === 'file');
}

function extractTransferFiles(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  if (dt.files?.length) return [...dt.files];
  return [...(dt.items || [])]
    .filter((item) => item.kind === 'file')
    .map((item) => item.getAsFile())
    .filter((file): file is File => Boolean(file));
}

function toMs(ts?: number): number {
  const raw = Number(ts || 0);
  if (!raw) return 0;
  return raw < 10000000000 ? raw * 1000 : raw;
}

/** 标题右侧短日期，对齐参考站 (MMDD) */
function formatHomeParenDate(ts?: number): string {
  const ms = toMs(ts);
  if (!ms) return '';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '';
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `(${m}${d})`;
}

/** 与画布闸门「编辑于…」口径一致的相对时间 */
function formatHomeEditedLabel(ts?: number): string {
  const ms = toMs(ts);
  if (!ms) return '编辑于 --';
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '编辑于 --';
  const diff = Date.now() - date.getTime();
  if (diff < 0) return '编辑于 刚刚';
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return '编辑于 几秒前';
  const min = Math.floor(sec / 60);
  if (min < 60) return `编辑于 ${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `编辑于 ${hr} 小时前`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `编辑于 ${day} 天前`;
  return `编辑于 ${date.toLocaleDateString('zh-CN')}`;
}

export function CoverHomeWorkspace() {
  const { openInfiniteCanvas, openCanvasWorkspace, warmInfiniteCanvas } = useShellNavigation();
  const user = useAuthStore((s) => s.user);
  const addNotice = useStore((s) => s.addNotice);
  const [prompt, setPrompt] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [skillId, setSkillId] = useState('');
  const [agentModel, setAgentModel] = useState<AgentModelId>(() => readStoredAgentModel());
  const [attachments, setAttachments] = useState<HomeAgentAttachment[]>([]);
  const [scriptFile, setScriptFile] = useState<File | null>(null);
  const [sending, setSending] = useState(false);
  const [menu, setMenu] = useState<'plus' | 'skills' | null>(null);
  const [isFileDragOver, setIsFileDragOver] = useState(false);
  const [recent, setRecent] = useState<CanvasListItem[]>([]);
  const [loadingRecent, setLoadingRecent] = useState(false);
  const [creating, setCreating] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const dragDepthRef = useRef(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const attachmentInputRef = useRef<HTMLInputElement | null>(null);
  const scriptInputRef = useRef<HTMLInputElement | null>(null);

  const canSend = Boolean(prompt.trim() || attachments.length || scriptFile);
  const selectedSkill = agentPlaybooks.find((item) => item.id === skillId);
  const hasChips = Boolean(selectedSkill || attachments.length || scriptFile);

  useEffect(() => {
    if (!expanded) return;
    const onPointerDown = (event: PointerEvent) => {
      if ((event.target as Element)?.closest?.('.dg-select-menu')) return;
      if (dockRef.current?.contains(event.target as Node)) return;
      if (menu) {
        setMenu(null);
        return;
      }
      if (!prompt.trim() && !attachments.length && !scriptFile) {
        setExpanded(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (menu) {
        event.preventDefault();
        setMenu(null);
        return;
      }
      if (!prompt.trim() && !attachments.length && !scriptFile) {
        event.preventDefault();
        setExpanded(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [attachments.length, expanded, menu, prompt, scriptFile]);

  useEffect(() => {
    if (!expanded) {
      textareaRef.current?.blur();
      return;
    }
    const frame = requestAnimationFrame(() => textareaRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [expanded]);

  const addAttachment = (file: File) => {
    const media = isVideoFile(file) ? 'video' as const : 'image' as const;
    const id = `home-attachment-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    if (media === 'image') {
      const reader = new FileReader();
      reader.onload = () => {
        setAttachments((items) => [...items, { id, name: file.name, url: String(reader.result || ''), media }]);
      };
      reader.readAsDataURL(file);
      return;
    }
    setAttachments((items) => [
      ...items,
      { id, name: file.name, url: URL.createObjectURL(file), media },
    ]);
  };

  const enqueueFiles = (rawFiles: FileList | File[]) => {
    const files = [...(rawFiles || [])].filter(Boolean);
    if (!files.length) return;
    let latestScript: File | null = null;
    const mediaFiles: File[] = [];
    for (const file of files) {
      if (isScriptDocFile(file)) {
        latestScript = file;
      } else if (isSupportedMediaFile(file)) {
        mediaFiles.push(file);
      }
    }
    if (!latestScript && !mediaFiles.length) {
      addNotice('仅支持拖入或上传图片、视频及 .txt / .md / .docx / .pdf 脚本文档。', 'error');
      return;
    }
    if (latestScript) setScriptFile(latestScript);
    for (const mediaFile of mediaFiles) addAttachment(mediaFile);
    setExpanded(true);
    setMenu(null);
  };

  const handleScriptFile = (file: File | undefined) => {
    if (!file) return;
    enqueueFiles([file]);
  };

  const updateAgentModel = (next: string) => {
    setAgentModel(writeStoredAgentModel(next));
  };

  const reloadRecent = useCallback(async () => {
    if (!user) {
      setRecent([]);
      return;
    }
    setLoadingRecent(true);
    try {
      setRecent(await fetchRecentCanvases(3));
    } catch {
      setRecent([]);
    } finally {
      setLoadingRecent(false);
    }
  }, [user]);

  useEffect(() => {
    void reloadRecent();
  }, [reloadRecent]);

  const handleSend = async () => {
    if (!canSend || sending) return;
    if (!user) {
      addNotice('请先登录后再使用创作输入', 'error');
      return;
    }
    setSending(true);
    try {
      const canvasId = await createAndOpenCanvas({ warmInfiniteCanvas, openInfiniteCanvas });
      let scriptMention: HomeAgentScriptMention | undefined;
      if (scriptFile) {
        const form = new FormData();
        form.append('file', scriptFile);
        form.append('canvasId', canvasId);
        const response = await fetch('/api/canvas-agent/upload-script', {
          method: 'POST',
          credentials: 'same-origin',
          body: form,
        });
        const data = await response.json() as {
          nodeId?: string;
          title?: string;
          preview?: string;
          error?: string;
          node?: Record<string, unknown>;
        };
        if (!response.ok || !data.nodeId || !data.title) {
          throw new Error(data.error || '脚本文档上传失败。');
        }
        if (data.node) {
          const { applyServerCanvasMutation } = await import('../lib/infiniteCanvas/canvasEngine.js');
          applyServerCanvasMutation({ nodes: [data.node] });
        }
        scriptMention = {
          id: data.nodeId,
          title: data.title,
          type: 'prompt',
          ...(data.preview ? { preview: data.preview } : {}),
        };
      }
      const launchPrompt = prompt.trim() || (
        scriptMention
          ? `请阅读这份脚本文档「${scriptMention.title}」，开始创作。`
          : attachments.length
            ? '请参考上传的素材开始创作。'
            : ''
      );
      if (!launchPrompt && !attachments.length) throw new Error('请输入创作内容或上传参考素材。');
      setPendingHomeAgentLaunch({
        canvasId,
        prompt: launchPrompt,
        ...(skillId ? { skillId } : {}),
        agentModel,
        ...(attachments.length ? { attachments } : {}),
        ...(scriptMention ? { scriptMention } : {}),
      });
      window.dispatchEvent(new CustomEvent(HOME_AGENT_LAUNCH_EVENT, {
        detail: { canvasId },
      }));
      setPrompt('');
      setAttachments([]);
      setScriptFile(null);
      setSkillId('');
      setExpanded(false);
      setMenu(null);
    } catch (error) {
      addNotice(error instanceof Error ? error.message : '创建画布失败', 'error');
    } finally {
      setSending(false);
    }
  };

  const handleCreate = async () => {
    if (!user) {
      addNotice('请先登录后再新建项目', 'error');
      return;
    }
    if (creating) return;
    setCreating(true);
    try {
      await createAndOpenCanvas({ warmInfiniteCanvas, openInfiniteCanvas });
    } catch (e) {
      addNotice(e instanceof Error ? e.message : '创建画布失败', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleOpen = async (id: string) => {
    if (openingId) return;
    setOpeningId(id);
    try {
      await openExistingCanvas(id, { warmInfiniteCanvas, openInfiniteCanvas });
    } catch (e) {
      addNotice(e instanceof Error ? e.message : '打开画布失败', 'error');
    } finally {
      setOpeningId(null);
    }
  };

  return (
    <div className="relative z-10 flex min-h-[100dvh] w-full flex-col">
      <div className="cover-home-main mx-auto flex w-full max-w-[980px] flex-1 flex-col px-6 md:px-10">
        <h1 className="cover-home-title font-headline">把脑海里的画面，直接拍成电影</h1>
        <div ref={dockRef} className={cn('cover-home-agent-dock-wrap', expanded && 'is-expanded')}>
          <div
            className={cn(
              'cover-home-agent-shell',
              expanded && 'is-expanded',
              hasChips && 'has-chips',
              isFileDragOver && 'is-file-drag-over',
            )}
            onDragEnter={(event) => {
              if (!isExternalFileDrag(event.dataTransfer)) return;
              event.preventDefault();
              event.stopPropagation();
              dragDepthRef.current += 1;
              setIsFileDragOver(true);
            }}
            onDragOver={(event) => {
              if (!isExternalFileDrag(event.dataTransfer)) return;
              event.preventDefault();
              event.stopPropagation();
              event.dataTransfer.dropEffect = 'copy';
              if (!isFileDragOver) setIsFileDragOver(true);
            }}
            onDragLeave={(event) => {
              if (!isExternalFileDrag(event.dataTransfer)) return;
              event.preventDefault();
              event.stopPropagation();
              dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
              if (dragDepthRef.current === 0) setIsFileDragOver(false);
            }}
            onDrop={(event) => {
              if (!isExternalFileDrag(event.dataTransfer)) return;
              event.preventDefault();
              event.stopPropagation();
              dragDepthRef.current = 0;
              setIsFileDragOver(false);
              const dropped = extractTransferFiles(event.dataTransfer);
              if (dropped.length) enqueueFiles(dropped);
            }}
          >
            <button
              type="button"
              className="cover-home-agent-capsule cover-home-agent-capsule-row"
              onClick={() => setExpanded(true)}
              aria-label="打开 Agent 创作输入"
              tabIndex={expanded ? -1 : 0}
            >
              <span className="cover-home-agent-badge" aria-hidden="true">
                <Sparkles className="h-4 w-4" strokeWidth={1.6} />
              </span>
              <span className="cover-home-agent-capsule-copy">
                <span>描述想法、上传参考图或输入</span>
                <kbd className="cover-home-agent-kbd">/</kbd>
                <span>调用技能，让 Agent 帮你开始画布创作</span>
              </span>
              <span className={cn('cover-home-agent-send-btn', canSend && 'is-ready')} aria-hidden="true">
                <ArrowUp className="h-4 w-4" strokeWidth={2.25} />
              </span>
            </button>
            <div className="cover-home-agent-expanded" aria-hidden={!expanded}>
                {hasChips ? (
                  <div className="cover-home-agent-chips">
                    {selectedSkill ? (
                      <span className="cover-home-agent-chip is-skill">
                        <Sparkles className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
                        <span>{selectedSkill.title}</span>
                        <button type="button" onClick={() => setSkillId('')} aria-label="移除技能"><X className="h-3 w-3" /></button>
                      </span>
                    ) : null}
                    {attachments.map((file) => (
                      <span className="cover-home-agent-chip is-attachment" key={file.id}>
                        {file.media === 'image' ? (
                          <img src={file.url} alt="" />
                        ) : (
                          <Video className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
                        )}
                        <span>{file.name}</span>
                        <button
                          type="button"
                          onClick={() => {
                            if (typeof file.url === 'string' && file.url.startsWith('blob:')) {
                              try {
                                URL.revokeObjectURL(file.url);
                              } catch {
                                /* ignore */
                              }
                            }
                            setAttachments((items) => items.filter((item) => item.id !== file.id));
                          }}
                          aria-label={`移除 ${file.name}`}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                    {scriptFile ? (
                      <span className="cover-home-agent-chip is-script">
                        <FileText className="h-3.5 w-3.5" strokeWidth={1.7} aria-hidden="true" />
                        <span>{scriptFile.name}</span>
                        <button type="button" onClick={() => setScriptFile(null)} aria-label="移除脚本文档"><X className="h-3 w-3" /></button>
                      </span>
                    ) : null}
                  </div>
                ) : null}

                <textarea
                  ref={textareaRef}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onPaste={(event) => {
                    const pastedFiles = extractTransferFiles(event.clipboardData);
                    if (!pastedFiles.length) return;
                    event.preventDefault();
                    event.stopPropagation();
                    enqueueFiles(pastedFiles);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      void handleSend();
                      return;
                    }
                    if (e.key === '/') {
                      const beforeSlash = prompt.slice(
                        0,
                        e.currentTarget.selectionStart ?? prompt.length,
                      );
                      if (!prompt || /\s$/.test(beforeSlash)) {
                        e.preventDefault();
                        setMenu('skills');
                      }
                    }
                  }}
                  rows={3}
                  placeholder="描述你想创造的画面…"
                  className="cover-home-prompt-input cover-home-agent-textarea"
                />

                <div className="cover-home-agent-toolbar">
                  <div className="cover-home-agent-tools">
                    <button
                      type="button"
                      className="cover-home-agent-tool-btn"
                      aria-label="添加素材或脚本文档"
                      aria-expanded={menu === 'plus'}
                      onClick={() => setMenu((value) => (value === 'plus' ? null : 'plus'))}
                    >
                      <Plus className="h-4 w-4" strokeWidth={2} />
                    </button>
                    <button
                      type="button"
                      className={cn('cover-home-agent-tool-btn cover-home-agent-skill-btn', skillId && 'is-active')}
                      aria-expanded={menu === 'skills'}
                      onClick={() => setMenu((value) => (value === 'skills' ? null : 'skills'))}
                    >
                      <Sparkles className="h-3.5 w-3.5" strokeWidth={1.7} />
                      <span>{selectedSkill?.title || '技能'}</span>
                    </button>
                    <DgSelect
                      className="cover-home-agent-model"
                      title={agentModel === 'auto' ? '根据任务智能匹配模型' : undefined}
                      value={agentModel}
                      options={AGENT_MODEL_OPTIONS}
                      onChange={updateAgentModel}
                      aria-label="Agent 模型"
                    />
                  </div>
                  <button
                    type="button"
                    className={cn('cover-home-prompt-send', canSend && 'is-ready')}
                    onClick={() => void handleSend()}
                    disabled={!canSend || sending}
                    aria-label={sending ? '发送中' : '发送'}
                  >
                    {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" strokeWidth={2.25} />}
                  </button>
                </div>

                <input
                  ref={attachmentInputRef}
                  type="file"
                  accept="image/*,video/*"
                  multiple
                  hidden
                  onChange={(event) => {
                    const files = event.target.files ? [...event.target.files] : [];
                    event.target.value = '';
                    if (files.length) enqueueFiles(files);
                  }}
                />
                <input
                  ref={scriptInputRef}
                  type="file"
                  accept=".txt,.md,.docx,.pdf"
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    handleScriptFile(file);
                  }}
                />
            </div>
          </div>
          <AnimatePresence>
            {menu === 'plus' ? (
              <motion.div
                key="cover-agent-plus-menu"
                initial={{ opacity: 0, y: -6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4, scale: 0.98 }}
                className="cover-home-agent-menu cover-home-agent-menu-plus"
              >
                <button type="button" onClick={() => attachmentInputRef.current?.click()}>
                  <ImagePlus className="h-4 w-4" strokeWidth={1.7} />
                  <span>上传参考图 / 视频</span>
                </button>
                <button type="button" onClick={() => scriptInputRef.current?.click()}>
                  <FileText className="h-4 w-4" strokeWidth={1.7} />
                  <span>上传脚本文档（txt/md/docx/pdf）</span>
                </button>
              </motion.div>
            ) : null}
            {menu === 'skills' ? (
              <motion.div
                key="cover-agent-skill-menu"
                initial={{ opacity: 0, y: -6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4, scale: 0.98 }}
                className="cover-home-agent-menu cover-home-agent-menu-skills"
              >
                <div className="cover-home-agent-menu-head">选择技能</div>
                {agentPlaybooks.filter((item) => !item.hiddenInPicker).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={item.id === skillId ? 'is-active' : ''}
                    onClick={() => {
                      setSkillId(item.id);
                      setMenu(null);
                      textareaRef.current?.focus();
                    }}
                  >
                    <Sparkles className="h-4 w-4" strokeWidth={1.7} />
                    <span>
                      <strong>{item.title}</strong>
                      <small>{item.when}</small>
                    </span>
                  </button>
                ))}
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>

        <motion.div
          initial={{ opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ ...spring, delay: 0.06 }}
          className="mt-6 md:mt-7"
        >
          <div className="cover-home-project-row">
            <button
              type="button"
              onClick={() => void handleCreate()}
              disabled={creating}
              className="cover-home-project-card cover-home-project-new"
            >
              <span className="cover-home-project-new-icon">
                {creating ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Plus className="h-4 w-4" strokeWidth={2} />
                )}
              </span>
              <span className="cover-home-project-title">{creating ? '创建中…' : '新建项目'}</span>
              <span className="cover-home-project-meta">直接进入画布</span>
            </button>

            {loadingRecent
              ? Array.from({ length: 3 }).map((_, i) => (
                  <div key={`sk-${i}`} className="cover-home-project-card cover-home-project-skeleton" />
                ))
              : recent.map((item) => {
                  const parenDate = formatHomeParenDate(item.created_at || item.updated_at);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => void handleOpen(item.id)}
                      disabled={openingId === item.id}
                      className="cover-home-project-card"
                    >
                      <div
                        className={cn(
                          'cover-home-project-thumb',
                          !item.preview_url && 'cover-home-project-thumb-empty',
                        )}
                      >
                        {item.preview_url ? (
                          <img src={item.preview_url} alt="" className="h-full w-full object-cover" />
                        ) : (
                          <LayoutGrid className="h-5 w-5 text-[#e5e2e1]/35" strokeWidth={1.4} aria-hidden />
                        )}
                      </div>
                      <span className="cover-home-project-copy">
                        <span className="cover-home-project-title truncate">
                          {openingId === item.id
                            ? '打开中…'
                            : `${item.title || 'Untitled'}${parenDate ? ` ${parenDate}` : ''}`}
                        </span>
                        <span className="cover-home-project-meta">
                          {formatHomeEditedLabel(item.updated_at || item.created_at)}
                        </span>
                      </span>
                    </button>
                  );
                })}

            {!loadingRecent && user && recent.length === 0 ? (
              <div className="cover-home-project-card cover-home-project-empty pointer-events-none">
                <span className="cover-home-project-meta">还没有最近项目</span>
              </div>
            ) : null}

            {!user ? (
              <div className="cover-home-project-card cover-home-project-empty pointer-events-none">
                <span className="cover-home-project-meta">登录后显示最近项目</span>
              </div>
            ) : null}
          </div>

          <div className="mt-3 flex justify-end md:mt-3.5">
            <button
              type="button"
              onClick={openCanvasWorkspace}
              className="cover-home-all-projects-btn inline-flex items-center gap-1 text-[13px] font-medium text-[#e5e2e1]/55 transition-colors hover:text-[#e5e2e1]"
            >
              所有项目
              <ArrowRight className="h-3.5 w-3.5" strokeWidth={2} aria-hidden />
            </button>
          </div>
        </motion.div>
      </div>

      <HomeCarouselStrip />
    </div>
  );
}
