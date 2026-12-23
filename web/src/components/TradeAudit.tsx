import type { J } from '../api';
import { dt, num, tone, usd } from '../fmt';

export function TradeAudit({ trade }: { trade: J }) {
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
