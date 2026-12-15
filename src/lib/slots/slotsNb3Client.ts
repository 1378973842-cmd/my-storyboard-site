import type { SlotsAssetNode, SlotsAssetVariant } from '../../types/slots';

export type SlotsNb3Resolution = '1K' | '2K' | '4K';
export type SlotsNb3ThinkingLevel = 'minimal' | 'medium' | 'high';

export type SlotsNb3GenerateParams = {
  prompt: string;
  imageInputs?: string[];
  aspectRatio?: string;
  resolution?: SlotsNb3Resolution;
  transparent?: boolean;
  thinkingLevel?: SlotsNb3ThinkingLevel;
  systemPrompt?: string;
};

export type SlotsNb3GenerateResult = {
  url: string;
  imageUrls: string[];
};

export type SlotsNb3PostToolResult = {
  url: string;
  width?: number;
  height?: number;
};

const POLL_INTERVAL_MS = 2000;
const POLL_TIMEOUT_MS = 180_000;

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('已取消生成任务', 'AbortError');
  }
}

function waitWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('已取消生成任务', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('已取消生成任务', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function pollTaskUntilSettled<T extends { status?: string; error?: string }>(
  statusUrl: string,
  signal?: AbortSignal,
): Promise<T> {
  const startedAt = Date.now();
  while (true) {
    throwIfAborted(signal);
    if (Date.now() - startedAt > POLL_TIMEOUT_MS) {
      throw new Error('生成任务超时（超过 180 秒），请稍后重试');
    }
    await waitWithSignal(POLL_INTERVAL_MS, signal);
    const res = await fetch(statusUrl, {
      method: 'GET',
      credentials: 'same-origin',
      signal,
    });
    const data = (await res.json().catch(() => ({}))) as T;
    if (!res.ok) {
      throw new Error(data?.error || `查询任务状态失败（HTTP ${res.status}）`);
    }
    if (data.status === 'SUCCESS') {
      return data;
    }
    if (data.status === 'FAILED') {
      throw new Error(data.error || '生成失败');
    }
  }
}

export async function generateSlotsWithNb3(
  params: SlotsNb3GenerateParams,
  opts?: { signal?: AbortSignal },
): Promise<SlotsNb3GenerateResult> {
  throwIfAborted(opts?.signal);
  const submitRes = await fetch('/api/slots/nb3/submit', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
    signal: opts?.signal,
  });
  const submitData = (await submitRes.json().catch(() => ({}))) as {
    taskId?: string;
    error?: string;
  };
  if (!submitRes.ok || !submitData.taskId) {
    throw new Error(submitData?.error || `提交 NB3 生图失败（HTTP ${submitRes.status}）`);
  }

  const final = await pollTaskUntilSettled<{
    status?: string;
    url?: string;
    imageUrls?: string[];
    error?: string;
  }>(`/api/slots/nb3/status?taskId=${encodeURIComponent(submitData.taskId)}`, opts?.signal);

  const imageUrls = Array.isArray(final.imageUrls)
    ? final.imageUrls.filter(Boolean)
    : final.url
      ? [final.url]
      : [];
  const url = String(final.url || imageUrls[0] || '').trim();
  if (!url) {
    throw new Error('NB3 未返回结果图片');
  }
  return { url, imageUrls };
}

export async function runSlotsNb3PostTool(
  tool: 'cutout' | 'upscale',
  imageUrl: string,
  resolution: '2K' | '4K' = '2K',
  opts?: { signal?: AbortSignal },
): Promise<SlotsNb3PostToolResult> {
  throwIfAborted(opts?.signal);
  const cleanUrl = String(imageUrl || '').trim();
  if (!cleanUrl) {
    throw new Error('缺少待处理的图片地址');
  }

  const submitRes = await fetch('/api/runninghub/v2/nb3-tool/submit', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tool,
      imageUrl: cleanUrl,
      ...(tool === 'upscale' ? { resolution } : {}),
      preserveOriginalSize: true,
    }),
    signal: opts?.signal,
  });
  const submitData = (await submitRes.json().catch(() => ({}))) as {
    taskId?: string;
    error?: string;
  };
  if (!submitRes.ok || !submitData.taskId) {
    throw new Error(submitData?.error || `提交 ${tool} 处理失败（HTTP ${submitRes.status}）`);
  }

  const final = await pollTaskUntilSettled<{
    status?: string;
    url?: string;
    width?: number;
    height?: number;
    error?: string;
  }>(`/api/runninghub/v2/nb3-tool/status?taskId=${encodeURIComponent(submitData.taskId)}`, opts?.signal);

  if (!final.url) {
    throw new Error(`${tool} 处理完成但未返回结果地址`);
  }
  return {
    url: final.url,
    width: final.width,
    height: final.height,
  };
}

export async function runSlotsNb3MaskRepaint(
  params: {
    imageUrl: string;
    maskUrl: string;
    prompt: string;
  },
  opts?: { signal?: AbortSignal },
): Promise<SlotsNb3PostToolResult> {
  throwIfAborted(opts?.signal);
  const imageUrl = String(params.imageUrl || '').trim();
  const maskUrl = String(params.maskUrl || '').trim();
  const prompt = String(params.prompt || '').trim();

  if (!imageUrl) throw new Error('缺少待重绘的原图地址');
  if (!maskUrl) throw new Error('缺少涂抹蒙版图片地址');
  if (!prompt) throw new Error('请输入局部修改提示词');

  const submitRes = await fetch('/api/runninghub/v2/nb3-tool/submit', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tool: 'mask_repaint',
      imageUrl,
      maskUrl,
      prompt,
      preserveOriginalSize: true,
    }),
    signal: opts?.signal,
  });
  const submitData = (await submitRes.json().catch(() => ({}))) as {
    taskId?: string;
    error?: string;
  };
  if (!submitRes.ok || !submitData.taskId) {
    throw new Error(submitData?.error || `提交局部涂抹重绘失败（HTTP ${submitRes.status}）`);
  }

  const final = await pollTaskUntilSettled<{
    status?: string;
    url?: string;
    width?: number;
    height?: number;
    error?: string;
  }>(`/api/runninghub/v2/nb3-tool/status?taskId=${encodeURIComponent(submitData.taskId)}`, opts?.signal);

  if (!final.url) {
    throw new Error('局部重绘完成但未返回结果地址');
  }
  return {
    url: final.url,
    width: final.width,
    height: final.height,
  };
}

/**
 * 智能组装 NB3 生成入参（双轨画风锚点版）：
 * 1) 按资产分类自动择优选择画风锚点：
 *    - bg / popup_wheel 优先注入「场景氛围锚点」（强调退后空气感、不抢前景转轮），未设时回退图标锚点；
 *    - symbol / frame / header / side_widget 优先注入「图标/UI 笔触锚点」（强调高饱和、强剪影、清晰材质分层），未设时回退场景锚点；
 * 2) 节点存在 referenceImageUrl → 附带构图/线框参考图 + 对齐构图提示；
 * 3) 选中非首变体且节点主图/首变体有图 → 附带原造型参考图锁定本体辨识度。
 */
export function composeSlotsGeneratePayload(input: {
  asset: SlotsAssetNode;
  variant?: SlotsAssetVariant | null;
  sceneStyleAnchorUrl?: string;
  sceneStyleAnchorLocked?: boolean;
  iconStyleAnchorUrl?: string;
  iconStyleAnchorLocked?: boolean;
  extraReferenceUrl?: string;
  promptOverride?: string;
  extraInstruction?: string;
}): { prompt: string; imageInputs: string[] } {
  const {
    asset,
    variant,
    sceneStyleAnchorUrl = '',
    sceneStyleAnchorLocked = false,
    iconStyleAnchorUrl = '',
    iconStyleAnchorLocked = false,
    extraReferenceUrl = '',
    promptOverride,
    extraInstruction,
  } = input;

  const refs: string[] = [];
  const pushRef = (url: string | undefined) => {
    const clean = String(url || '').trim();
    if (clean && !refs.includes(clean)) refs.push(clean);
  };

  const parts: string[] = [];
  const basePrompt = String(
    promptOverride ?? variant?.prompt ?? asset.prompt ?? `${asset.name}`,
  ).trim();
  if (basePrompt) parts.push(basePrompt);
  if (extraInstruction?.trim()) parts.push(extraInstruction.trim());

  const cleanSceneAnchor = sceneStyleAnchorLocked ? String(sceneStyleAnchorUrl || '').trim() : '';
  const cleanIconAnchor = iconStyleAnchorLocked ? String(iconStyleAnchorUrl || '').trim() : '';
  const isSceneTrack = asset.category === 'bg' || asset.category === 'popup_wheel';

  if (isSceneTrack) {
    if (cleanSceneAnchor) {
      pushRef(cleanSceneAnchor);
      parts.push(
        '严格对齐参考图（场景氛围锚点）的商业 Slots 世界观、色调情绪与光影透视；中景保持适度退后与空气感层次，留足清晰视觉落脚点且不与前景转轮框抢夺注意力。',
      );
    } else if (cleanIconAnchor) {
      pushRef(cleanIconAnchor);
      parts.push(
        '参考所附美术风格锚点的色彩体系与光影基调营造统一场景氛围，保持中景克制退后，突出商业 Slots 空间层次感。',
      );
    }
  } else {
    if (cleanIconAnchor) {
      pushRef(cleanIconAnchor);
      parts.push(
        '严格对齐参考图（图标/UI 笔触锚点）的商业 Slots 厚涂笔触、金属/宝石材质分层、高饱和色彩体系与强外轮廓剪影，确保在 173×157 小格实机下辨识度拉满。',
      );
    } else if (cleanSceneAnchor) {
      pushRef(cleanSceneAnchor);
      parts.push(
        '严格对齐参考图（场景画风锚点）的美术风格与配色体系，同时强化主体高饱和质感、强剪影轮廓与清晰材质分层，便于直接叠加于转轮之上。',
      );
    }
  }

  const cleanRef = String(asset.referenceImageUrl || '').trim();
  if (cleanRef) {
    pushRef(cleanRef);
    parts.push(`按局部构图/线框参考图保持主体结构、轮廓比例与摆放重心一致。`);
  }

  const firstVarId = asset.variants[0]?.id;
  const mainOrFirstUrl = String(
    asset.variants[0]?.imageUrl || asset.imageUrl || '',
  ).trim();
  const isNonFirstVariant = Boolean(variant && firstVarId && variant.id !== firstVarId);
  if (isNonFirstVariant && mainOrFirstUrl) {
    pushRef(mainOrFirstUrl);
    parts.push(
      `以主造型参考图为基准，锁定主体角色/器物的原始轮廓、五官与造型特征，仅按当前变体「${variant!.label}」要求升级材质、特效与状态。`,
    );
  }

  if (extraReferenceUrl?.trim()) {
    pushRef(extraReferenceUrl);
  }

  if (asset.transparentBackground) {
    parts.push('输出完整独立主体组件，纯透明背景（无任何白底、黑底或棋盘格），边缘干净利落，无多余文字水印。');
  }

  return {
    prompt: parts.join('\n'),
    imageInputs: refs.slice(0, 14),
  };
}
