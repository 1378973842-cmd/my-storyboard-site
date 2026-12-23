import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

type Category = 'llm' | 'image' | 'video';

type PricingRow = {
  model: string;
  category: Category;
  calls: number;
  units: number;
  costUsd: number;
  estimatedCalls: number;
  unpricedCalls?: number;
};

type BillingPayload = {
  summary: {
    totalCostUsd: number;
    claudeCostUsd: number;
    qwenCostUsd: number;
    otherCostUsd: number;
    cacheSavedUsd: number;
    totalCalls: number;
    imageCostUsd: number;
    videoCostUsd: number;
    imageCount: number;
    videoCount: number;
    videoTotalSec: number;
    grandTotalCostUsd: number;
  };
  byModel: PricingRow[];
  byDate: Array<{
    date: string;
    llmCostUsd: number;
    imageCostUsd: number;
    videoCostUsd: number;
    totalCostUsd: number;
    calls: number;
    estimatedCalls: number;
  }>;
  pricingNote: string;
};

type RangeKey = 'today' | '7d' | '30d' | 'all' | 'custom';
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CATEGORY_LABEL: Record<Category, string> = { llm: '对话', image: '生图', video: '生视频' };

function localDate(offsetDays: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function money(value: number): string {
  return `$${(Number(value) || 0).toFixed(4)}`;
}

function EstimatedBadge({ count }: { count: number }) {
  if (!count) return null;
  return <span className="ml-2 rounded-full bg-[#3a2c1b] px-1.5 py-0.5 text-[9px] text-[#ffb866]/80">估算</span>;
}

export function BillingStatsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [range, setRange] = useState<RangeKey>('7d');
  const [category, setCategory] = useState<'all' | Category>('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [data, setData] = useState<BillingPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const query = useMemo(() => {
    if (range === 'custom') {
      const params = new URLSearchParams();
      if (DATE_RE.test(startDate)) params.set('startDate', startDate);
      if (DATE_RE.test(endDate)) params.set('endDate', endDate);
      return params.toString();
    }
    if (range === 'all') return 'range=all';
    const params = new URLSearchParams();
    if (range === 'today') {
      const today = localDate(0);
      params.set('startDate', today);
      params.set('endDate', today);
    } else if (range === '7d') {
      params.set('startDate', localDate(-6));
      params.set('endDate', localDate(0));
    } else {
      params.set('startDate', localDate(-29));
      params.set('endDate', localDate(0));
    }
    return params.toString();
  }, [range, startDate, endDate]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    void fetch(`/api/canvas-agent/billing/summary?${query}`, { credentials: 'same-origin' })
      .then(async (response) => {
        const body = await response.json() as BillingPayload & { error?: string };
        if (!response.ok) throw new Error(body.error || '费用查询失败');
        if (!cancelled) setData(body);
      })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [open, query]);

  const modelRows = (data?.byModel || []).filter((row) => category === 'all' || row.category === category);

  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[140] flex items-center justify-center bg-black/65 p-4" role="presentation" onMouseDown={onClose}>
      <section
        className="flex max-h-[88vh] w-full max-w-[1040px] flex-col overflow-hidden rounded-2xl bg-[#111] text-[#e5e2e1] shadow-2xl"
        aria-label="费用统计"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-4 px-6 pb-4 pt-5">
          <div>
            <h2 className="font-serif text-[20px] tracking-tight">费用统计</h2>
            <p className="mt-1 text-[11px] text-[#e5e2e1]/40">对话模型 + RunningHub 生图 / 生视频 · 美元估算</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-2 text-[#e5e2e1]/45 hover:bg-white/[0.05] hover:text-[#e5e2e1]" aria-label="关闭">
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="flex flex-wrap items-center gap-2 px-6 pb-4">
          {([
            ['today', '今天'], ['7d', '近 7 天'], ['30d', '近 30 天'], ['all', '全部'],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setRange(key)}
              className={`rounded-full px-3 py-1.5 text-[12px] transition-colors ${range === key ? 'bg-[#ffb866] text-[#1a1410]' : 'bg-white/[0.05] text-[#e5e2e1]/65 hover:bg-white/[0.09]'}`}
            >
              {label}
            </button>
          ))}
          <span className="ml-1 text-[11px] text-[#e5e2e1]/35">自定义</span>
          <input type="date" value={startDate} onChange={(event) => { setStartDate(event.target.value); setRange('custom'); }} className="rounded-lg bg-[#1d1d1d] px-2 py-1.5 text-[11px] text-[#e5e2e1]" />
          <span className="text-[#e5e2e1]/25">—</span>
          <input type="date" value={endDate} onChange={(event) => { setEndDate(event.target.value); setRange('custom'); }} className="rounded-lg bg-[#1d1d1d] px-2 py-1.5 text-[11px] text-[#e5e2e1]" />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
          {error ? <p className="mb-4 rounded-xl bg-[#3a1d1d] px-4 py-3 text-[12px] text-[#fca5a5]">{error}</p> : null}
          {loading && !data ? <p className="py-16 text-center text-[12px] text-[#e5e2e1]/35">加载中…</p> : null}
          {data ? (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
                <div className="rounded-xl bg-[#1b1b1b] px-4 py-3">
                  <p className="text-[11px] text-[#e5e2e1]/40">区间总费用（全部模型）</p>
                  <p className="mt-1 font-serif text-[22px] tracking-tight text-[#ffb866]">{money(data.summary.grandTotalCostUsd)}</p>
                  <p className="mt-1 text-[10px] text-[#e5e2e1]/30">{data.summary.totalCalls} 次调用</p>
                </div>
                <div className="rounded-xl bg-[#1b1b1b] px-4 py-3">
                  <p className="text-[11px] text-[#e5e2e1]/40">对话模型</p>
                  <p className="mt-1 font-serif text-[20px] tracking-tight text-[#e5e2e1]">{money(data.summary.totalCostUsd)}</p>
                  <p className="mt-1 text-[10px] text-[#e5e2e1]/30">Claude {money(data.summary.claudeCostUsd)} · 千问 {money(data.summary.qwenCostUsd)}</p>
                </div>
                <div className="rounded-xl bg-[#1b1b1b] px-4 py-3">
                  <p className="text-[11px] text-[#e5e2e1]/40">生图模型</p>
                  <p className="mt-1 font-serif text-[20px] tracking-tight text-[#e5e2e1]">{money(data.summary.imageCostUsd)}</p>
                  <p className="mt-1 text-[10px] text-[#e5e2e1]/30">{data.summary.imageCount} 张</p>
                </div>
                <div className="rounded-xl bg-[#1b1b1b] px-4 py-3">
                  <p className="text-[11px] text-[#e5e2e1]/40">生视频模型</p>
                  <p className="mt-1 font-serif text-[20px] tracking-tight text-[#e5e2e1]">{money(data.summary.videoCostUsd)}</p>
                  <p className="mt-1 text-[10px] text-[#e5e2e1]/30">{data.summary.videoCount} 条 · {data.summary.videoTotalSec.toFixed(1)} 秒</p>
                </div>
                <div className="rounded-xl bg-[#1b1b1b] px-4 py-3">
                  <p className="text-[11px] text-[#e5e2e1]/40">缓存节省</p>
                  <p className="mt-1 font-serif text-[20px] tracking-tight text-[#7ec9a2]">{money(data.summary.cacheSavedUsd)}</p>
                </div>
              </div>

              <div className="mb-2 mt-6 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[13px] font-medium text-[#e5e2e1]/80">模型明细</h3>
                <div className="flex gap-1.5">
                  {([['all', '全部'], ['llm', '对话'], ['image', '生图'], ['video', '生视频']] as const).map(([key, label]) => (
                    <button key={key} type="button" onClick={() => setCategory(key)} className={`rounded-full px-2.5 py-1 text-[10px] ${category === key ? 'bg-white/[0.12] text-[#e5e2e1]' : 'text-[#e5e2e1]/40 hover:text-[#e5e2e1]/70'}`}>{label}</button>
                  ))}
                </div>
              </div>
              <div className="overflow-x-auto rounded-xl bg-[#171717]">
                <table className="w-full min-w-[680px] text-left text-[11px]">
                  <thead className="text-[#e5e2e1]/35">
                    <tr>
                      <th className="px-4 py-2.5 font-normal">模型</th>
                      <th className="px-3 py-2.5 font-normal">类型</th>
                      <th className="px-3 py-2.5 font-normal">用量</th>
                      <th className="px-3 py-2.5 font-normal">调用</th>
                      <th className="px-4 py-2.5 text-right font-normal">费用</th>
                    </tr>
                  </thead>
                  <tbody className="text-[#e5e2e1]/65">
                    {modelRows.length ? modelRows.map((row) => (
                      <tr key={`${row.category}:${row.model}`} className="odd:bg-white/[0.02]">
                        <td className="px-4 py-2.5 text-[#e5e2e1]/85">{row.model}<EstimatedBadge count={row.estimatedCalls} /></td>
                        <td className="px-3 py-2.5"><span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[9px] text-[#e5e2e1]/55">{CATEGORY_LABEL[row.category]}</span></td>
                        <td className="px-3 py-2.5">{row.category === 'llm' ? `${row.units.toLocaleString()} tok` : row.category === 'image' ? `${row.units} 张` : `${row.units.toFixed(1)} 秒`}</td>
                        <td className="px-3 py-2.5">{row.calls}</td>
                        <td className="px-4 py-2.5 text-right text-[#ffb866]">{row.unpricedCalls === row.calls ? '待核价' : money(row.costUsd)}{row.unpricedCalls && row.unpricedCalls < row.calls ? `（另有 ${row.unpricedCalls} 次待核价）` : ''}</td>
                      </tr>
                    )) : <tr><td colSpan={5} className="px-4 py-6 text-center text-[#e5e2e1]/30">暂无记录</td></tr>}
                  </tbody>
                </table>
              </div>

              <h3 className="mb-2 mt-6 text-[13px] font-medium text-[#e5e2e1]/80">按日期</h3>
              <div className="overflow-x-auto rounded-xl bg-[#171717]">
                <table className="w-full min-w-[620px] text-left text-[11px]">
                  <thead className="text-[#e5e2e1]/35">
                    <tr>
                      <th className="px-4 py-2.5 font-normal">日期</th>
                      <th className="px-3 py-2.5 font-normal">对话</th>
                      <th className="px-3 py-2.5 font-normal">生图</th>
                      <th className="px-3 py-2.5 font-normal">生视频</th>
                      <th className="px-4 py-2.5 text-right font-normal">合计</th>
                    </tr>
                  </thead>
                  <tbody className="text-[#e5e2e1]/65">
                    {data.byDate.length ? data.byDate.map((row) => (
                      <tr key={row.date} className="odd:bg-white/[0.02]">
                        <td className="px-4 py-2.5 text-[#e5e2e1]/85">{row.date}<EstimatedBadge count={row.estimatedCalls} /></td>
                        <td className="px-3 py-2.5">{money(row.llmCostUsd)}</td>
                        <td className="px-3 py-2.5">{money(row.imageCostUsd)}</td>
                        <td className="px-3 py-2.5">{money(row.videoCostUsd)}</td>
                        <td className="px-4 py-2.5 text-right text-[#ffb866]">{money(row.totalCostUsd)}</td>
                      </tr>
                    )) : <tr><td colSpan={5} className="px-4 py-6 text-center text-[#e5e2e1]/30">暂无日期记录</td></tr>}
                  </tbody>
                </table>
              </div>
              <p className="mt-4 text-[10px] leading-relaxed text-[#e5e2e1]/30">{data.pricingNote}</p>
            </>
          ) : null}
        </div>
      </section>
    </div>,
    document.body,
  );
}
