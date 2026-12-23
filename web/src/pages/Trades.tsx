import { useState } from 'react';
import { csvUrl, type J } from '../api';
import { Async, Badge, Btn, Card, Table, useApi } from '../components/ui';
import { dt, num, pct, tone, usd } from '../fmt';

function TradeAudit({ trade }: { trade: J }) {
  const e = trade.evaluation as J | null;
  const n = e?.numeric as J | null;
  const c = e?.candle as J | null;
  const setup = e?.setup as J | null;
  const controls = e?.controls as J | null;
  const external = e?.externalAi as J | null;
  return (
    <details className="min-w-[20rem] max-w-2xl whitespace-normal">
      <summary className="cursor-pointer text-gold">Abrir ficha</summary>
      {!e ? <p className="mt-2 text-xs text-muted">A avaliação detalhada não foi armazenada para este registro histórico; nenhum critério foi reconstruído.</p> : (
        <div className="mt-2 grid gap-2 rounded-lg border border-edge bg-navy/70 p-3 text-xs">
          <div><b>Decisão:</b> {e.evaluator === 'quantitative_m1' ? 'IA quantitativa M1' : 'rompimento da faixa'} · modo {e.aiMode} · {e.aiArmed ? 'armada' : 'não armada'}</div>
          {c && <div><b>Candle do sinal:</b> O {num(c.open)} · H {num(c.high)} · L {num(c.low)} · C {num(c.close)} · sinal {dt(trade.signalTime)}</div>}
          {setup && <div><b>Setup:</b> {setup.side === 'long' ? 'compra' : 'venda'} · faixa {num(setup.rangeLow)}–{num(setup.rangeHigh)} · nível de rompimento {num(setup.breakoutLevel)} · buffer {num(setup.breakoutBufferUsd)} · EMA {num(setup.ema)} ({setup.emaConfirmed ? 'confirmada' : 'não confirmada'})</div>}
          {n && <div><b>Score quantitativo:</b> {n.pattern} · direção do candle {n.directionMatched ? 'alinhada' : 'divergente'} · score {num(n.score, 3)} (mín. {num(n.thresholds.minScore, 2)}) · corpo {num(n.bodyRatio, 3)} (mín. {num(n.thresholds.minBodyRatio, 2)}) · fechamento {num(n.closeLocation, 3)} (mín. {num(n.thresholds.minCloseLocation, 2)}) · força rompimento {num(n.breakoutStrength, 3)} · impulso {num(n.impulseAtr, 3)} ATR (máx. {num(n.thresholds.maxImpulseAtr, 1)}) · {n.accepted ? 'aprovado' : `reprovado: ${n.reason}`}</div>}
          {!n && <div><b>Score quantitativo:</b> não disponível para este sinal.</div>}
          <div><b>Controles:</b> {controls?.entriesAllowed ? 'entradas liberadas' : 'entradas bloqueadas'} · blackout de notícias {controls?.newsBlackout ? 'ativo' : 'inativo'} · custo {num(controls?.costR, 3)} R · {controls?.maxCostR > 0 ? `máximo ${num(controls.maxCostR, 3)} R` : 'portão de custo desativado'} · operações no dia {controls?.entriesToday}/{controls?.maxEntriesPerDay} · {controls?.outcome === 'entry_created' ? 'entrada autorizada' : `sinal suprimido: ${controls?.reason}`}</div>
          <div><b>IA externa:</b> {external ? `${external.decision ?? 'sem direção'} · ${external.pattern} · confiança ${num(external.confidence, 2)} · ${external.reason || 'sem motivo informado'}${external.veto ? ` · veto ${external.veto.active ? 'ativo' : 'inativo'}: ${external.veto.reason}` : ''}` : 'sem avaliação externa associada ao sinal'}</div>
          <div><b>Execução e resultado:</b> {trade.result === 'win' ? 'ganho' : trade.result === 'loss' ? 'perda' : 'empate'} · entrada simulada {num(trade.entryPrice)} · saída {num(trade.exitPrice)} · bruto {usd(trade.pnlGross)} · custos {usd(trade.costsTotal)} · líquido <span className={tone(trade.pnlNet)}>{usd(trade.pnlNet)}</span> · {num(trade.rMultiple, 2)} R · saída: {trade.exitReason}{trade.ambiguous ? ' (SL e TP no mesmo candle; stop priorizado)' : ''}</div>
        </div>
      )}
    </details>
  );
}

export default function Trades() {
  const [side, setSide] = useState('');
  const [result, setResult] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const q = new URLSearchParams();
  if (side) q.set('side', side);
  if (result) q.set('result', result);
  if (from) q.set('from', from);
  if (to) q.set('to', to);
  const st = useApi<J>(`/api/trades?${q}`);
  const qs = q.toString();
  return (
    <Card title="Operações simuladas" right={<div className="flex gap-2"><a href={csvUrl(`/api/trades?format=csv&locale=pt-BR${qs ? '&' + qs : ''}`)}><Btn>CSV (Excel, pt-BR)</Btn></a><a href={csvUrl(`/api/trades?format=csv${qs ? '&' + qs : ''}`)}><Btn>CSV (en)</Btn></a></div>}>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <select value={side} onChange={(e) => setSide(e.target.value)}><option value="">Compra e venda</option><option value="long">Compra</option><option value="short">Venda</option></select>
        <select value={result} onChange={(e) => setResult(e.target.value)}><option value="">Todos os resultados</option><option value="win">Só ganhos</option><option value="loss">Só perdas</option><option value="break_even">Empate</option></select>
        <label className="text-muted">de <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="text-muted">até <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      <Async state={st}>
        {st.data && <Table empty="Nenhuma operação encontrada." head={['ID', 'Entrada', 'Saída', 'Tipo', 'Preço ent.', 'Preço saída', 'Lotes', 'Stop', 'Alvo', 'Custos*', 'Resultado', 'R', '%', 'Motivo entrada', 'Motivo saída', 'Versão', 'Auditoria']}
          rows={st.data.trades.map((t: J) => [
            <span className="font-mono text-xs">{t.id.slice(0, 14)}</span>, dt(t.entryTime), dt(t.exitTime), t.side === 'long' ? 'Compra' : 'Venda',
            num(t.entryPrice), num(t.exitPrice), num(t.lots), num(t.stop), num(t.target), usd(t.costsTotal),
            <b className={tone(t.pnlNet)}>{usd(t.pnlNet)}</b>, <span className={tone(t.rMultiple)}>{num(t.rMultiple, 2)}</span>, <span className={tone(t.pnlPct)}>{pct(t.pnlPct)}</span>, t.entryReason,
            <span>{t.exitReason} {t.ambiguous && <Badge kind="warn">SL/TP no mesmo candle</Badge>}</span>, `v${t.strategyVersion}`, <TradeAudit trade={t} />])} />}
      </Async>
      <p className="mt-3 text-xs text-muted">*Custos estimados (spread, slippage, comissão, financiamento), não observados. R = resultado líquido / risco inicial. Horários em UTC.</p>
    </Card>
  );
}
