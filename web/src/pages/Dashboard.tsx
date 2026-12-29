import { ago, dt, num, pct, tone, usd } from '../fmt';
import { AiCard } from '../components/ai';
import { Async, Badge, Card, Notice, Stat, Table, useApi } from '../components/ui';
import type { J } from '../api';

const marketBadge = (s: string) => ({ open: <Badge kind="ok">Aberto</Badge>, closed: <Badge kind="off">Fechado</Badge>, stale: <Badge kind="bad">Dados atrasados</Badge>, unknown: <Badge kind="warn">Sem dados</Badge> } as J)[s] ?? <Badge kind="off">{s}</Badge>;
const simBadge = (s: string) => ({ ativo: <Badge kind="ok">Ativo</Badge>, pausado: <Badge kind="warn">Entradas pausadas</Badge>, suspenso_por_risco: <Badge kind="bad">Suspenso por risco</Badge>, desligado: <Badge kind="off">Desligado</Badge> } as J)[s] ?? <Badge kind="off">{s}</Badge>;

export default function Dashboard() {
  const st = useApi<J>('/api/dashboard', 30000);
  const reversal = useApi<J>('/api/reversal/status', 30000);
  return (
    <Async state={st}>
      {st.data && (() => {
        const d = st.data;
        const m = d.metrics;
        return (
          <div className="space-y-4">
            {d.source.status !== 'ok' && <Notice kind={d.source.status === 'unavailable' ? 'bad' : 'warn'}>Fonte de dados <b>{d.source.status}</b>{d.source.validatedAt ? '' : ' — ainda não validada: a simulação contínua não deve ser ligada antes disso (Configurações).'}</Notice>}
            {d.market.state === 'stale' && <Notice kind="bad">Último candle com {ago(d.price?.ageSec)} de idade: o simulador não opera com dados atrasados.</Notice>}
            <Card title={`${d.symbol} — ouro em dólares por onça troy`}>
              {d.price ? (
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div><div className="num text-4xl font-bold text-gold-soft">{num(d.price.close)}</div><div className="text-xs text-muted">fechamento do último candle M1 · {dt(d.price.ts)} · idade {ago(d.price.ageSec)}</div></div>
                  <div className="space-y-1 text-right text-sm"><div>Fonte: <b>{d.source.id}</b> <Badge kind={d.source.status === 'ok' ? 'ok' : 'warn'}>{d.source.status}</Badge></div><div>Mercado: {marketBadge(d.market.state)}</div><div>Simulador: {simBadge(d.simulator.status)}</div></div>
                </div>
              ) : <p className="text-muted">Ainda não há candles reais armazenados. Valide a fonte e ligue a simulação (ou faça um backfill) em Configurações.</p>}
            </Card>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="Capital inicial" value={usd(d.capital.initial)} />
              <Stat label="Patrimônio virtual" value={usd(d.capital.equity)} />
              <Stat label="Lucro/prejuízo acumulado" value={usd(d.capital.pnl)} cls={tone(d.capital.pnl)} />
              <Stat label="Rentabilidade" value={pct(d.capital.returnPct)} cls={tone(d.capital.returnPct)} />
              <Stat label="Operações abertas" value={m.openTrades} />
              <Stat label="Operações encerradas" value={m.closedTrades} />
              <Stat label="Taxa de acerto" value={pct(m.winRatePct, 1)} sub={m.closedTrades < 30 ? 'amostra pequena (<30)' : undefined} />
              <Stat label="Profit Factor" value={num(m.profitFactor)} />
              <Stat label="Drawdown máximo" value={pct(m.maxDrawdownPct)} cls={m.maxDrawdownPct > 0 ? 'text-down' : ''} />
              <Stat label="Expectativa/operação" value={usd(m.expectancy)} cls={tone(m.expectancy)} />
              <Stat label="Custos totais (estimados)" value={usd(m.costsTotal)} />
              <Stat label="Última atualização da fonte" value={<span className="text-base">{dt(d.source.lastOkAt)}</span>} />
            </div>
            <Card title="Posições abertas">
              <Table head={['Lado', 'Lotes', 'Entrada', 'Preço', 'Stop', 'Alvo']} rows={d.openPositions.map((p: J) => [p.side === 'long' ? 'Compra' : 'Venda', num(p.lots), dt(p.entry_ts), num(p.entry_price), num(p.stop), num(p.target)])} empty="Nenhuma posição aberta." />
            </Card>
            <AiCard />
            <Async state={reversal}>
              {reversal.data && (
                <Card title="Reversão Seletiva (experimental)">
                  <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                    <Stat label="Modo" value={reversal.data.mode} />
                    <Stat label="Motivo" value={reversal.data.reason ?? '—'} />
                    <Stat label="Sinais hoje" value={reversal.data.signalsToday} />
                    <Stat label="Trades fechados" value={reversal.data.closedTrades} />
                    <Stat label="Taxa de acerto" value={pct(reversal.data.winRatePct, 1)} />
                    <Stat label="Profit factor líquido" value={reversal.data.profitFactor === null ? '—' : num(reversal.data.profitFactor)} />
                    <Stat label="Drawdown" value={pct(reversal.data.drawdownPct)} />
                    <Stat label="Progresso para 100" value={`${reversal.data.countTo100}/100`} />
                  </div>
                  <p className="mt-3 text-xs text-muted">Método experimental, 100% virtual. Evidência fora da amostra (preset v2): ~4,5 entradas por dia, profit factor 1,24 com custo de US$ 0,25 e 1,16 com US$ 0,40, positivo em 4 de 7 anos, com exposição simultânea maior que o limite de risco do projeto. Não é recomendação financeira.</p>
                </Card>
              )}
            </Async>
            <Notice kind="info">Simulação 100% virtual com dados reais de mercado. Custos de spread/slippage são <b>estimados</b> (a fonte gratuita não informa Bid/Ask). Nenhuma ordem real é enviada.</Notice>
          </div>
        );
      })()}
    </Async>
  );
}
