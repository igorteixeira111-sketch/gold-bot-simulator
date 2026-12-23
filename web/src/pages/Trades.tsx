import { useState } from 'react';
import { csvUrl, type J } from '../api';
import { TradeAudit } from '../components/TradeAudit';
import { Async, Badge, Btn, Card, Table, useApi } from '../components/ui';
import { dt, num, pct, tone, usd } from '../fmt';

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
