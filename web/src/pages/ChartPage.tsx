import { CandlestickSeries, ColorType, LineSeries, LineStyle, createChart, createSeriesMarkers, type SeriesMarker, type Time, type UTCTimestamp } from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import { Async, Badge, Card, Notice, useApi } from '../components/ui';
import type { J } from '../api';
import { dt, num, pct, usd } from '../fmt';

const PERIODS: [string, number][] = [['2 h', 120], ['6 h', 360], ['12 h', 720], ['1 dia', 1440], ['2 dias', 2880]];
const t = (x: number) => x as UTCTimestamp;

export default function ChartPage() {
  const [limit, setLimit] = useState(720);
  const [day, setDay] = useState('');
  const path = day ? `/api/chart?from=${day}&limit=3000` : `/api/chart?limit=${limit}`;
  const st = useApi<J>(path, day ? 0 : 10000);
  const ai = useApi<J>('/api/ai/latest', 5000);
  const shadow = useApi<J>('/api/ai/shadow', 10000);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const d = st.data;
    if (!d || !box.current || !d.candles.length) return;
    const chart = createChart(box.current, {
      autoSize: true, height: 460,
      layout: { background: { type: ColorType.Solid, color: '#09112a' }, textColor: '#9aa8cf' },
      grid: { vertLines: { color: '#16244c' }, horzLines: { color: '#16244c' } },
      timeScale: { timeVisible: true, secondsVisible: false, borderColor: '#1d2d5e' }, rightPriceScale: { borderColor: '#1d2d5e' },
    });
    const cs = chart.addSeries(CandlestickSeries, { upColor: '#22c55e', downColor: '#ef4444', wickUpColor: '#22c55e', wickDownColor: '#ef4444', borderVisible: false });
    cs.setData(d.candles.map((c: J) => ({ time: t(c.ts), open: c.open, high: c.high, low: c.low, close: c.close })));
    const ema = chart.addSeries(LineSeries, { color: '#d4af37', lineWidth: 2, priceLineVisible: false, lastValueVisible: false, title: `EMA ${d.params.emaPeriod}` });
    ema.setData(d.ema.map((e: J) => ({ time: t(e.ts), value: e.value })));
    const lastTs: number = d.candles[d.candles.length - 1].ts;
    const seg = (color: string, style: LineStyle, a: number, b: number, v: number, title?: string) => {
      if (b <= a) return;
      const s = chart.addSeries(LineSeries, { color, lineWidth: 1, lineStyle: style, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, title });
      s.setData([{ time: t(a), value: v }, { time: t(b), value: v }]);
    };
    for (const r of d.ranges) {
      const end = Math.min(lastTs, r.end + 9 * 3600);
      seg('#8b9bc7', LineStyle.Dashed, r.start, end, r.hi);
      seg('#8b9bc7', LineStyle.Dashed, r.start, end, r.lo);
      const buffer = d.params.breakoutBufferUsd ?? 0;
      seg('#d4af37', LineStyle.Dotted, r.start, end, r.hi + buffer);
      seg('#d4af37', LineStyle.Dotted, r.start, end, r.lo - buffer);
    }
    const markers: SeriesMarker<Time>[] = [];
    if (d.position) {
      const positionStart = d.position.entryTs;
      seg('#ef4444', LineStyle.Dashed, positionStart, lastTs, d.position.stop);
      seg('#22c55e', LineStyle.Dashed, positionStart, lastTs, d.position.target);
      markers.push({
        time: t(positionStart),
        position: d.position.side === 'long' ? 'belowBar' : 'aboveBar',
        shape: d.position.side === 'long' ? 'arrowUp' : 'arrowDown',
        color: d.position.side === 'long' ? '#22c55e' : '#ef4444',
        text: d.position.side === 'long' ? 'POSIÇÃO LONG' : 'POSIÇÃO SHORT',
      });
    }
    for (const tr of d.trades) {
      const win = tr.pnlNet > 0;
      seg('#ef4444', LineStyle.Dotted, tr.entryTs, tr.exitTs, tr.stop);
      seg('#22c55e', LineStyle.Dotted, tr.entryTs, tr.exitTs, tr.target);
      markers.push({ time: t(tr.entryTs), position: tr.side === 'long' ? 'belowBar' : 'aboveBar', shape: tr.side === 'long' ? 'arrowUp' : 'arrowDown', color: '#d4af37', text: tr.side === 'long' ? 'C' : 'V' });
      markers.push({ time: t(tr.exitTs), position: tr.side === 'long' ? 'aboveBar' : 'belowBar', shape: 'circle', color: win ? '#22c55e' : '#ef4444', text: `${win ? '+' : ''}${tr.pnlNet.toFixed(0)}` });
    }
    for (const signal of d.signals ?? []) {
      if (!signal.side) continue;
      markers.push({
        time: t(signal.ts),
        position: signal.side === 'long' ? 'belowBar' : 'aboveBar',
        shape: signal.side === 'long' ? 'arrowUp' : 'arrowDown',
        color: signal.status === 'acted' ? '#d4af37' : '#64748b',
        text: signal.status === 'suppressed' ? 'BLOQUEADO' : signal.side === 'long' ? 'COMPRA IA' : 'VENDA IA',
      });
    }
    markers.sort((a, b) => (a.time as number) - (b.time as number));
    createSeriesMarkers(cs, markers);
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [st.data]);

  return (
    <div className="space-y-3">
      {ai.data && (
        <div className="grid gap-3 md:grid-cols-[1.55fr_1fr_1fr]">
          <div className="rounded-xl border border-edge bg-panel/80 p-4 shadow-lg">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs uppercase tracking-[0.18em] text-muted">Inteligência M1</span>
              <span className="flex items-center gap-2 text-xs"><span className={`h-2 w-2 rounded-full ${ai.data.aiArmed ? 'animate-pulse bg-up' : 'bg-muted'}`} />{ai.data.aiArmed ? 'EXECUTANDO' : 'EM OBSERVAÇÃO'}</span>
            </div>
            <div className="flex items-end justify-between gap-3">
              <div>
                <div className={`num text-3xl font-black ${ai.data.numericSignal?.side === 'long' ? 'text-up' : ai.data.numericSignal?.side === 'short' ? 'text-down' : 'text-gold-soft'}`}>
                  {ai.data.numericSignal?.details?.signalCode === 1 ? 'COMPRAR' : ai.data.numericSignal?.details?.signalCode === -1 ? 'VENDER' : 'AGUARDAR'}
                </div>
                <div className="mt-1 text-xs text-muted">{ai.data.numericSignal?.details?.pattern ?? 'nenhum padrão'} · {ai.data.numericSignal?.reason ?? 'sem sinal'} · {ai.data.numericSignal?.candle_ts ? dt(ai.data.numericSignal.candle_ts) : '—'}</div>
              </div>
              <Badge kind={ai.data.mode === 'active' && ai.data.aiArmed ? 'ok' : ai.data.mode === 'active' ? 'warn' : 'off'}>
                {ai.data.mode === 'active' ? (ai.data.aiArmed ? 'ACTIVE · ARMED' : 'ACTIVE · DESARMADA') : ai.data.mode === 'shadow' ? 'SHADOW' : 'OFF'}
              </Badge>
            </div>
          </div>
          <div className="rounded-xl border border-edge bg-panel/80 p-4">
            <div className="text-xs uppercase tracking-[0.18em] text-muted">Posição virtual</div>
            {st.data?.position ? (
              <div className="mt-2">
                <div className={`text-xl font-bold ${st.data.position.side === 'long' ? 'text-up' : 'text-down'}`}>{st.data.position.side === 'long' ? 'LONG' : 'SHORT'} · {num(st.data.position.lots)} lote(s)</div>
                <div className="mt-1 grid grid-cols-3 gap-2 text-xs"><span className="text-muted">Entrada<b className="mt-1 block text-white">{num(st.data.position.entryPrice)}</b></span><span className="text-muted">Stop<b className="mt-1 block text-down">{num(st.data.position.stop)}</b></span><span className="text-muted">Alvo<b className="mt-1 block text-up">{num(st.data.position.target)}</b></span></div>
              </div>
            ) : <div className="mt-3 text-lg font-semibold text-muted">SEM POSIÇÃO</div>}
          </div>
          <div className="rounded-xl border border-edge bg-panel/80 p-4">
            <div className="text-xs uppercase tracking-[0.18em] text-muted">Score do candle atual</div>
            <div className="mt-1 num text-3xl font-black text-gold-soft">{num(ai.data.numericSignal?.details?.score, 2)}</div>
            <div className="mt-1 text-xs text-muted">corpo {pct((ai.data.numericSignal?.details?.bodyRatio ?? 0) * 100, 0)} · impulso {num(ai.data.numericSignal?.details?.impulseAtr, 2)} ATR</div>
          </div>
        </div>
      )}
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_280px]">
        <Card title="Mercado ao vivo — M1" right={
          <div className="flex flex-wrap items-center justify-end gap-2">
            {PERIODS.map(([l, n]) => <button key={l} onClick={() => { setDay(''); setLimit(n); }} className={`rounded-md border px-2 py-1 text-xs ${!day && limit === n ? 'border-gold bg-gold/10 text-gold' : 'border-edge text-muted'}`}>{l}</button>)}
            <input type="date" value={day} onChange={(e) => setDay(e.target.value)} aria-label="Dia específico (UTC)" className="text-xs" />
          </div>}>
          <Async state={st}>
            {st.data && (st.data.candles.length === 0
              ? <Notice kind="warn">Nenhum candle real armazenado neste período. O gráfico não exibe valores fictícios.</Notice>
              : <div ref={box} className="h-[520px] w-full" />)}
          </Async>
          {st.data && (
            <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] text-muted sm:grid-cols-4">
              <span><b className="text-gold">━</b> EMA {st.data.params.emaPeriod}</span><span>┅ faixa 08:00–09:00 UTC</span>
              <span><b className="text-gold">┄</b> gatilho de rompimento</span><span>┆ limite superior/inferior da faixa</span>
              <span>▲ compra IA</span><span>▼ venda IA</span>
              <span><b className="text-down">┈</b> stop</span><span><b className="text-up">┈</b> alvo</span><span><b className="text-up">●</b> ganho</span><span><b className="text-down">●</b> perda</span>
            </div>
          )}
        </Card>
        <div className="space-y-3">
          <Card title="Execução da IA">
            {st.data?.position ? (
              <div className="space-y-3">
                <Badge kind="ok">ORDEM ATIVA</Badge>
                <div className="text-xs text-muted">Entrada</div><div className="num text-lg font-bold">{usd(st.data.position.entryPrice)}</div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded border border-down/30 bg-down/10 p-2"><div className="text-[10px] text-muted">STOP</div><div className="num text-down">{num(st.data.position.stop)}</div></div>
                  <div className="rounded border border-up/30 bg-up/10 p-2"><div className="text-[10px] text-muted">ALVO</div><div className="num text-up">{num(st.data.position.target)}</div></div>
                </div>
                <div className="text-xs text-muted">Início: {dt(st.data.position.entryTs)}</div>
              </div>
            ) : <div className="py-5 text-center"><div className="text-2xl font-black text-muted">—</div><div className="mt-1 text-xs text-muted">Aguardando oportunidade real</div></div>}
          </Card>
          <Card title="Histórico automático">
            {st.data?.orders?.length ? (
              <div className="space-y-2">
                {st.data.orders.slice(0, 6).map((o: J, i: number) => (
                  <div key={`${o.signal_ts}-${i}`} className="flex items-center justify-between border-b border-edge/40 pb-2 text-xs">
                    <div><b className={o.side === 'long' ? 'text-up' : 'text-down'}>{o.side === 'long' ? 'COMPRA' : 'VENDA'}</b><div className="text-muted">{dt(o.filled_ts ?? o.signal_ts)}</div></div>
                    <Badge kind={o.status === 'filled' ? 'ok' : o.status === 'cancelled' ? 'off' : 'warn'}>{o.status}</Badge>
                  </div>
                ))}
              </div>
            ) : <p className="py-4 text-center text-xs text-muted">Nenhuma ordem registrada.</p>}
          </Card>
          <Card title="Livro shadow">
            {shadow.data ? (
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded border border-edge p-2"><span className="text-muted">Sinais</span><b className="mt-1 block text-lg">{shadow.data.signals.buy + shadow.data.signals.sell}</b></div>
                <div className="rounded border border-edge p-2"><span className="text-muted">Operações</span><b className="mt-1 block text-lg">{shadow.data.trades}</b></div>
                <div className="rounded border border-edge p-2"><span className="text-muted">Acerto</span><b className="mt-1 block text-lg">{shadow.data.winRate == null ? '—' : pct(shadow.data.winRate * 100, 1)}</b></div>
                <div className="rounded border border-edge p-2"><span className="text-muted">P/L</span><b className={`mt-1 block text-lg ${shadow.data.pnlNet >= 0 ? 'text-up' : 'text-down'}`}>{usd(shadow.data.pnlNet)}</b></div>
              </div>
            ) : <p className="py-4 text-center text-xs text-muted">Carregando shadow…</p>}
          </Card>
        </div>
      </div>
      {st.data?.gaps?.length > 0 && <Notice kind="warn">{st.data.gaps.length} período(s) sem dados nesta janela (nunca preenchidos): {st.data.gaps.slice(0, 5).map((g: J) => `${new Date(g.from_ts * 1000).toISOString().slice(5, 16)}→${new Date(g.to_ts * 1000).toISOString().slice(11, 16)} (${g.kind === 'expected' ? 'mercado fechado' : `${g.missing_candles} candles`})`).join(' · ')}</Notice>}
      <p className="text-xs text-muted">Gráfico por <a className="underline" href="https://www.tradingview.com/" target="_blank" rel="noreferrer">TradingView Lightweight Charts™</a>. Horários em UTC.</p>
    </div>
  );
}
