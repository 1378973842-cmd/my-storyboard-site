import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

type PricingRow = {
  model: string;
  calls: number;
  inputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  costUsd: number;
  cacheSavedUsd: number;
  estimatedCalls: number;
};

type BillingPayload = {
  summary: {
    totalCostUsd: number;
    claudeCostUsd: number;
    qwenCostUsd: number;
    otherCostUsd: number;
    cacheSavedUsd: number;
    totalCalls: number;
    totalInputTokens: number;
    totalCacheReadTokens: number;
    totalOutputTokens: number;
  };
  byModel: PricingRow[];
  byDate: Array<{
    date: string;
    calls: number;
    claudeCostUsd: number;
    qwenCostUsd: number;
    otherCostUsd: number;
    totalCostUsd: number;
    estimatedCalls: number;
  }>;
  pricingNote: string;
};

type RangeKey = 'today' | '7d' | '30d' | 'all' | 'custom';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function localDate(offsetDays: number): string {
  const date = new Date();
  date.setDate(date.getDate() + offsetDays);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function money(value: number): string {
  return `$${(Number(value) || 0).toFixed(4)}`;
}

export function BillingStatsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [range, setRange] = useState<RangeKey>('7d');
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

  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-[140] flex items-center justify-center bg-black/65 p-4" role="presentation" onMouseDown={onClose}>
      <section
        className="flex max-h-[88vh] w-full max-w-[980px] flex-col overflow-hidden rounded-2xl bg-[#111] text-[#e5e2e1] shadow-2xl"
        aria-label="费用统计"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-4 px-6 pb-4 pt-5">
          <div>
            <h2 className="font-serif text-[20px] tracking-tight">费用统计</h2>
            <p className="mt-1 text-[11px] text-[#e5e2e1]/40">Claude / 千问等大模型调用明细 · 美元估算</p>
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
          <input
            type="date"
            value={startDate}
            onChange={(event) => { setStartDate(event.target.value); setRange('custom'); }}
            className="rounded-lg bg-[#1d1d1d] px-2 py-1.5 text-[11px] text-[#e5e2e1]"
          />
          <span className="text-[#e5e2e1]/25">—</span>
          <input
            type="date"
            value={endDate}
            onChange={(event) => { setEndDate(event.target.value); setRange('custom'); }}
            className="rounded-lg bg-[#1d1d1d] px-2 py-1.5 text-[11px] text-[#e5e2e1]"
          />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
          {error ? <p className="mb-4 rounded-xl bg-[#3a1d1d] px-4 py-3 text-[12px] text-[#fca5a5]">{error}</p> : null}
          {loading && !data ? <p className="py-16 text-center text-[12px] text-[#e5e2e1]/35">加载中…</p> : null}
          {data ? (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {[
                  ['区间总费用', data.summary.totalCostUsd],
                  ['Claude 消耗', data.summary.claudeCostUsd],
                  ['千问消耗', data.summary.qwenCostUsd],
                  ['缓存节省', data.summary.cacheSavedUsd],
                ].map(([label, value]) => (
                  <div key={String(label)} className="rounded-xl bg-[#1b1b1b] px-4 py-3">
                    <p className="text-[11px] text-[#e5e2e1]/40">{label}</p>
                    <p className="mt-1 font-serif text-[20px] tracking-tight text-[#ffb866]">{money(Number(value))}</p>
                  </div>
                ))}
              </div>

              <h3 className="mb-2 mt-6 text-[13px] font-medium text-[#e5e2e1]/80">按模型</h3>
              <div className="overflow-x-auto rounded-xl bg-[#171717]">
                <table className="w-full min-w-[720px] text-left text-[11px]">
                  <thead className="text-[#e5e2e1]/35">
                    <tr>
                      <th className="px-4 py-2.5 font-normal">模型</th>
                      <th className="px-3 py-2.5 font-normal">调用</th>
                      <th className="px-3 py-2.5 font-normal">输入</th>
                      <th className="px-3 py-2.5 font-normal">缓存命中</th>
                      <th className="px-3 py-2.5 font-normal">输出</th>
                      <th className="px-4 py-2.5 text-right font-normal">费用</th>
                    </tr>
                  </thead>
                  <tbody className="text-[#e5e2e1]/65">
                    {data.byModel.length ? data.byModel.map((row) => (
                      <tr key={row.model} className="border-t border-white/[0.04]">
                        <td className="px-4 py-2.5 text-[#e5e2e1]/85">
                          {row.model}
                          {row.estimatedCalls > 0 ? (
                            <span className="ml-2 rounded-full bg-[#3a2c1b] px-1.5 py-0.5 text-[9px] text-[#ffb866]/80">估算</span>
                          ) : null}
                        </td>
                        <td className="px-3 py-2.5">{row.calls}</td>
                        <td className="px-3 py-2.5">{row.inputTokens.toLocaleString()}</td>
                        <td className="px-3 py-2.5">{row.cacheReadTokens.toLocaleString()}</td>
                        <td className="px-3 py-2.5">{row.outputTokens.toLocaleString()}</td>
                        <td className="px-4 py-2.5 text-right text-[#ffb866]">{money(row.costUsd)}</td>
                      </tr>
                    )) : <tr><td colSpan={6} className="px-4 py-6 text-center text-[#e5e2e1]/30">暂无调用记录</td></tr>}
                  </tbody>
                </table>
              </div>

              <h3 className="mb-2 mt-6 text-[13px] font-medium text-[#e5e2e1]/80">按日期</h3>
              <div className="overflow-x-auto rounded-xl bg-[#171717]">
                <table className="w-full min-w-[620px] text-left text-[11px]">
                  <thead className="text-[#e5e2e1]/35">
                    <tr>
                      <th className="px-4 py-2.5 font-normal">日期</th>
                      <th className="px-3 py-2.5 font-normal">调用</th>
                      <th className="px-3 py-2.5 font-normal">Claude</th>
                      <th className="px-3 py-2.5 font-normal">千问</th>
                      <th className="px-4 py-2.5 text-right font-normal">当日合计</th>
                    </tr>
                  </thead>
                  <tbody className="text-[#e5e2e1]/65">
                    {data.byDate.length ? data.byDate.map((row) => (
                      <tr key={row.date} className="border-t border-white/[0.04]">
                        <td className="px-4 py-2.5 text-[#e5e2e1]/85">
                          {row.date}
                          {row.estimatedCalls > 0 ? (
                            <span className="ml-2 rounded-full bg-[#3a2c1b] px-1.5 py-0.5 text-[9px] text-[#ffb866]/80">估算</span>
                          ) : null}
                        </td>
                        <td className="px-3 py-2.5">{row.calls}</td>
                        <td className="px-3 py-2.5">{money(row.claudeCostUsd)}</td>
                        <td className="px-3 py-2.5">{money(row.qwenCostUsd)}</td>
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
