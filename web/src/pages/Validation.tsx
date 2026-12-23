import { useState } from 'react';
import type { J } from '../api';
import { AiValidation, GatesCard, NewsAiCard } from '../components/ai';
import { Async, Card, Notice, Table, useApi } from '../components/ui';
import { dt, num, pct, tone, usd } from '../fmt';

const rowsOf = (b: J[]) => b.map((r) => [r.bucket, r.trades, <b className={tone(r.netPnl)}>{usd(r.netPnl)}</b>, usd(r.grossPnl), pct(r.winRatePct, 0), num(r.profitFactor)]);
const HEAD = ['Faixa', 'Operações', 'Líquido', 'Bruto', 'Acerto', 'PF'];

function Block({ title, s }: { title: string; s: J }) {
  return (
    <Card title={title}>
      <div className="mb-3 grid grid-cols-2 gap-2 text-sm md:grid-cols-5">
        <div>Operações: <b>{s.summary.trades}</b></div><div>Líquido: <b className={tone(s.summary.netPnl)}>{usd(s.summary.netPnl)}</b></div>
        <div>Acerto: <b>{pct(s.summary.winRatePct, 1)}</b></div><div>PF: <b>{num(s.summary.profitFactor)}</b></div><div>Expectativa: <b>{usd(s.summary.expectancy)}</b></div>
      </div>
      <div className="mb-3 rounded-lg border border-edge bg-navy/60 p-2 text-sm">Antes dos custos: <b className={tone(s.beforeAfterCosts.grossPnl)}>{usd(s.beforeAfterCosts.grossPnl)}</b> · custos estimados: <b>{usd(s.beforeAfterCosts.costsTotal)}</b> · depois dos custos: <b className={tone(s.beforeAfterCosts.netPnl)}>{usd(s.beforeAfterCosts.netPnl)}</b></div>
      <div className="grid gap-4 lg:grid-cols-3">
        <div><h3 className="mb-1 text-xs text-muted">Por hora (UTC, saída)</h3><Table head={HEAD} rows={rowsOf(s.byHour)} empty="Sem operações." /></div>
        <div><h3 className="mb-1 text-xs text-muted">Por dia da semana</h3><Table head={HEAD} rows={rowsOf(s.byWeekday)} empty="Sem operações." /></div>
        <div><h3 className="mb-1 text-xs text-muted">Por volatilidade (ATR na entrada)</h3><Table head={HEAD} rows={rowsOf(s.byVolatility)} empty="Sem operações." /></div>
      </div>
    </Card>
  );
}

export default function Validation() {
  const [run, setRun] = useState('');
  const st = useApi<J>(`/api/validation${run ? `?runId=${run}` : ''}`);
  return (
    <div className="space-y-4">
      <Async state={st}>
        {st.data && (
          <>
            {st.data.warnings.map((w: string) => <Notice key={w} kind="warn">{w}</Notice>)}
            <Card title="Backtests históricos (dados reais armazenados)" right={<select value={run} onChange={(e) => setRun(e.target.value)}><option value="">Último concluído</option>{st.data.backtests.map((b: J) => <option key={b.id} value={b.id}>#{b.id} {b.aiQuantitative ? 'IA M1' : 'base'} · {b.status}</option>)}</select>}>
              <Table empty="Nenhum backtest ainda. Crie um em Configurações (precisa de candles reais via backfill)." head={['#', 'Tipo', 'Versão', 'Período', 'Status', 'Progresso', 'Operações', 'Líquido', 'Buracos inesperados']}
                rows={st.data.backtests.map((b: J) => [b.id, b.aiQuantitative ? 'IA quantitativa M1' : 'Estratégia-base', `v${b.versionId}`, `${dt(b.from)} → ${dt(b.to)}`, b.status, `${b.processed}/${b.total}`, b.summary?.trades ?? '—', b.summary ? <b className={tone(b.summary.netPnl)}>{usd(b.summary.netPnl)}</b> : '—', b.dataRange?.unexpectedGaps ?? '—'])} />
            </Card>
            {st.data.backtest ? <Block title={`Backtest #${st.data.backtest.run} · ${st.data.backtest.aiQuantitative ? 'IA quantitativa M1' : 'estratégia-base'}`} s={st.data.backtest} /> : null}
            <Block title="Simulação contínua (ao vivo, época atual)" s={st.data.live} />
            <GatesCard />
            <NewsAiCard />
            <AiValidation />
            <Notice kind="info">O backtest de IA reproduz a regra quantitativa M1 e eventos de notícia cadastrados, não o LLM externo. Compare janelas não sobrepostas; amostras pequenas não são evidência estatística e resultados históricos não garantem desempenho futuro.</Notice>
          </>
        )}
      </Async>
    </div>
  );
}
