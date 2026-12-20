import { useState } from 'react';
import { csvUrl, type J } from '../api';
import { Async, Btn, Card, LineChart, Stat, Table, useApi } from '../components/ui';
import { num, pct, tone, usd } from '../fmt';

export default function Reports() {
  const [period, setPeriod] = useState('daily');
  const st = useApi<J>(`/api/reports?period=${period}`);
  return (
    <div className="space-y-4">
      <Card title="Relatórios" right={<div className="flex flex-wrap gap-2">
        {[['daily', 'Diário'], ['weekly', 'Semanal'], ['monthly', 'Mensal']].map(([k, l]) => <button key={k} onClick={() => setPeriod(k)} className={`rounded-md border px-2 py-1 text-xs ${period === k ? 'border-gold text-gold' : 'border-edge text-muted'}`}>{l}</button>)}
        <a href={csvUrl(`/api/reports?format=csv&locale=pt-BR&period=${period}`)}><Btn>CSV (Excel)</Btn></a></div>}>
        <Async state={st}>
          {st.data && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Stat label="Resultado líquido" value={usd(st.data.summary.netPnl)} cls={tone(st.data.summary.netPnl)} />
                <Stat label="Rentabilidade" value={pct(st.data.summary.returnPct)} cls={tone(st.data.summary.returnPct)} />
                <Stat label="Operações" value={st.data.summary.trades} />
                <Stat label="Taxa de acerto" value={pct(st.data.summary.winRatePct, 1)} />
                <Stat label="Profit Factor" value={num(st.data.summary.profitFactor)} />
                <Stat label="Expectativa/operação" value={usd(st.data.summary.expectancy)} cls={tone(st.data.summary.expectancy)} />
                <Stat label="Ganho médio / perda média" value={st.data.summary.payoff === null ? '—' : `${num(st.data.summary.payoff)} : 1`} sub={`${usd(st.data.summary.avgWin)} / ${usd(st.data.summary.avgLoss)}`} />
                <Stat label="Drawdown máximo" value={pct(st.data.summary.maxDrawdownPct)} cls="text-down" />
                <Stat label="Maior sequência de ganhos" value={st.data.summary.maxWinStreak} />
                <Stat label="Maior sequência de perdas" value={st.data.summary.maxLossStreak} />
                <Stat label="Resultado bruto" value={usd(st.data.summary.grossPnl)} />
                <Stat label="Custos (estimados)" value={usd(st.data.summary.costsTotal)} />
              </div>
              <Card title="Curva de patrimônio"><LineChart fill points={st.data.equity.map((e: J) => ({ x: e.ts, y: e.equity }))} /></Card>
              <Card title="Drawdown (%)"><LineChart invert color="#ef4444" fill points={st.data.drawdown.map((e: J) => ({ x: e.ts, y: e.drawdownPct }))} /></Card>
              <Table empty="Sem operações encerradas ainda." head={['Período', 'Operações', 'Líquido', 'Bruto', 'Custos', 'Acerto', 'Acumulado']}
                rows={st.data.periods.map((p: J) => [p.period, p.trades, <b className={tone(p.netPnl)}>{usd(p.netPnl)}</b>, usd(p.grossPnl), usd(p.costsTotal), pct(p.winRatePct, 0), <span className={tone(p.cumulative)}>{usd(p.cumulative)}</span>])} />
            </div>
          )}
        </Async>
      </Card>
    </div>
  );
}
