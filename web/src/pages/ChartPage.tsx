import { CandlestickSeries, ColorType, LineSeries, LineStyle, createChart, createSeriesMarkers, type SeriesMarker, type Time, type UTCTimestamp } from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import { Async, Card, Notice, useApi } from '../components/ui';
import type { J } from '../api';

const PERIODS: [string, number][] = [['2 h', 120], ['6 h', 360], ['12 h', 720], ['1 dia', 1440], ['2 dias', 2880]];
const t = (x: number) => x as UTCTimestamp;

export default function ChartPage() {
  const [limit, setLimit] = useState(720);
  const [day, setDay] = useState('');
  const path = day ? `/api/chart?from=${day}&limit=3000` : `/api/chart?limit=${limit}`;
  const st = useApi<J>(path, day ? 0 : 60000);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const d = st.data;
    if (!d || !box.current || !d.candles.length) return;
    const chart = createChart(box.current, {
      autoSize: true, height: 460,
      layout: { background: { type: ColorType.Solid, color: '#0a1330' }, textColor: '#8b9bc7' },
      grid: { vertLines: { color: '#14214b' }, horzLines: { color: '#14214b' } },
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
    }
    const markers: SeriesMarker<Time>[] = [];
    for (const tr of d.trades) {
      const win = tr.pnlNet > 0;
      seg('#ef4444', LineStyle.Dotted, tr.entryTs, tr.exitTs, tr.stop);
      seg('#22c55e', LineStyle.Dotted, tr.entryTs, tr.exitTs, tr.target);
      markers.push({ time: t(tr.entryTs), position: tr.side === 'long' ? 'belowBar' : 'aboveBar', shape: tr.side === 'long' ? 'arrowUp' : 'arrowDown', color: '#d4af37', text: tr.side === 'long' ? 'C' : 'V' });
      markers.push({ time: t(tr.exitTs), position: tr.side === 'long' ? 'aboveBar' : 'belowBar', shape: 'circle', color: win ? '#22c55e' : '#ef4444', text: `${win ? '+' : ''}${tr.pnlNet.toFixed(0)}` });
    }
    markers.sort((a, b) => (a.time as number) - (b.time as number));
    createSeriesMarkers(cs, markers);
    chart.timeScale().fitContent();
    return () => chart.remove();
  }, [st.data]);

  return (
    <div className="space-y-4">
      <Card title="Gráfico M1 — XAU/USD" right={
        <div className="flex flex-wrap items-center gap-2">
          {PERIODS.map(([l, n]) => <button key={l} onClick={() => { setDay(''); setLimit(n); }} className={`rounded-md border px-2 py-1 text-xs ${!day && limit === n ? 'border-gold text-gold' : 'border-edge text-muted'}`}>{l}</button>)}
          <input type="date" value={day} onChange={(e) => setDay(e.target.value)} aria-label="Dia específico (UTC)" className="text-xs" />
        </div>}>
        <Async state={st}>
          {st.data && (st.data.candles.length === 0
            ? <Notice kind="warn">Nenhum candle real armazenado neste período. O gráfico não exibe valores fictícios.</Notice>
            : <div ref={box} className="h-[460px] w-full" />)}
        </Async>
        {st.data && (
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
            <span><b className="text-gold">━</b> EMA {st.data.params.emaPeriod}</span><span>┅ faixa {st.data.params.rangeStart}–{st.data.params.rangeEnd} UTC</span>
            <span>▲▼ entrada (C/V)</span><span><b className="text-up">●</b> saída lucrativa</span><span><b className="text-down">●</b> saída com prejuízo</span><span><b className="text-down">┈</b> stop</span><span><b className="text-up">┈</b> alvo</span>
          </div>
        )}
      </Card>
      {st.data?.gaps?.length > 0 && <Notice kind="warn">{st.data.gaps.length} período(s) sem dados nesta janela (nunca preenchidos): {st.data.gaps.slice(0, 5).map((g: J) => `${new Date(g.from_ts * 1000).toISOString().slice(5, 16)}→${new Date(g.to_ts * 1000).toISOString().slice(11, 16)} (${g.kind === 'expected' ? 'mercado fechado' : `${g.missing_candles} candles`})`).join(' · ')}</Notice>}
      <p className="text-xs text-muted">Gráfico por <a className="underline" href="https://www.tradingview.com/" target="_blank" rel="noreferrer">TradingView Lightweight Charts™</a>. Horários em UTC.</p>
    </div>
  );
}
