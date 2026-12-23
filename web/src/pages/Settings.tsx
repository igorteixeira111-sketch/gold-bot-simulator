import { useCallback, useEffect, useState } from 'react';
import { ApiError, api, getToken, setToken, type J } from '../api';
import { AiAdmin } from '../components/ai';
import { Async, Badge, Btn, Card, Notice, Table, useApi } from '../components/ui';
import { dt, num } from '../fmt';

type Field = [path: string, label: string, kind?: 'text'];
const FIELDS: Field[] = [
  ['strategy.rangeStart', 'Início da faixa (UTC)', 'text'], ['strategy.rangeEnd', 'Fim da faixa (UTC)', 'text'], ['strategy.entryEnd', 'Fim das entradas (UTC)', 'text'], ['strategy.closeAt', 'Encerramento (UTC)', 'text'],
  ['strategy.emaPeriod', 'EMA (períodos)'], ['strategy.atrPeriod', 'ATR (períodos)'], ['strategy.stopAtrMin', 'Stop mín. (× ATR)'], ['strategy.stopAtrMax', 'Stop máx. (× ATR)'], ['strategy.rr', 'Risco:retorno (R)'], ['strategy.breakoutBufferUsd', 'Folga do rompimento (US$)'],
  ['risk.riskPerTradePct', 'Risco por operação (%)'], ['risk.maxEntriesPerDay', 'Entradas por dia'], ['risk.maxExposurePct', 'Exposição nominal máx. (%)'], ['risk.leverage', 'Alavancagem simulada'],
  ['strategy.filters.minRangeVsMedian', 'Filtro: faixa ≥ N × mediana (0=off)'], ['strategy.filters.maxCostR', 'Filtro: custo máx. em R (0=off)'],
  ['costs.spreadUsd', 'Spread estimado (US$/oz)'], ['costs.slippageUsd', 'Slippage estimado (US$/oz)'], ['costs.commissionPerLotUsd', 'Comissão (US$/lote)'], ['costs.financingPerLotNightUsd', 'Financiamento (US$/lote/noite)'],
];
const getP = (o: J, p: string): J => p.split('.').reduce((a, k) => a?.[k], o);

function Login({ onDone }: { onDone: () => void }) {
  const [tok, setTok] = useState('');
  const [err, setErr] = useState('');
  return (
    <Card title="Acesso administrativo">
      <form className="flex flex-wrap items-center gap-2" onSubmit={async (e) => {
        e.preventDefault(); setErr('');
        setToken(tok.trim());
        try { await api('/api/admin/whoami', { admin: true }); onDone(); } catch (x) { setToken(''); setErr((x as Error).message); }
      }}>
        <input type="password" autoComplete="off" placeholder="Token de administrador" value={tok} onChange={(e) => setTok(e.target.value)} className="w-80 max-w-full" />
        <Btn type="submit" kind="gold">Entrar</Btn>
        {err && <span className="text-sm text-down">{err}</span>}
      </form>
      <p className="mt-2 text-xs text-muted">O token fica apenas nesta aba (sessionStorage). Ele é gerado uma vez no passo de bootstrap descrito em docs/PUBLICAR.md.</p>
    </Card>
  );
}

function Admin({ active, onChanged, onLogout }: { active: J; onChanged: () => void; onLogout: () => void }) {
  const [msg, setMsg] = useState<{ kind: 'info' | 'bad'; text: string } | null>(null);
  const [src, setSrc] = useState<J>(null);
  const [logs, setLogs] = useState<J[]>([]);
  const [form, setForm] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [bf, setBf] = useState({ from: '', to: '' });
  const [bt, setBt] = useState({ from: '', to: '' });
  const [btAiQuantitative, setBtAiQuantitative] = useState(false);
  const [report, setReport] = useState<J>(null);

  const refresh = useCallback(async () => {
    try { setSrc(await api('/api/admin/source', { admin: true })); setLogs((await api('/api/admin/logs?limit=60', { admin: true })).logs); } catch (e) { setMsg({ kind: 'bad', text: (e as Error).message }); if (e instanceof ApiError && e.status === 401) onLogout(); }
  }, [onLogout]);
  useEffect(() => { void refresh(); }, [refresh]);

  const run = async (label: string, path: string, body?: unknown) => {
    setMsg({ kind: 'info', text: `${label}…` });
    try {
      const r = await api(path, { method: 'POST', admin: true, body: body ?? {} });
      setMsg({ kind: 'info', text: `${label}: concluído.` });
      if (path.endsWith('/source/validate')) setReport(r);
      onChanged(); await refresh(); return r;
    } catch (e) {
      const details = e instanceof ApiError && Array.isArray(e.details) ? ` — ${(e.details as string[]).join('; ')}` : '';
      setMsg({ kind: 'bad', text: `${label}: ${(e as Error).message}${details}` });
    }
  };

  const createVersion = () => {
    const params: J = {};
    for (const [p, v] of Object.entries(form)) {
      if (v === '') continue;
      const kind = FIELDS.find((f) => f[0] === p)?.[2];
      const keys = p.split('.');
      let o = params;
      for (const k of keys.slice(0, -1)) o = (o[k] ??= {});
      o[keys[keys.length - 1]] = kind === 'text' ? v : Number(v.replace(',', '.'));
    }
    if (!Object.keys(params).length) return setMsg({ kind: 'bad', text: 'Altere ao menos um campo.' });
    void run('Criar versão', '/api/admin/versions', { params, note }).then((r) => { if (r) setForm({}); });
  };

  const createBacktest = () => {
    void run(
      btAiQuantitative ? 'Criar backtest IA quantitativa M1' : 'Criar backtest da estratégia-base',
      '/api/admin/backtests',
      { ...bt, aiQuantitative: btAiQuantitative },
    );
  };

  const srcStatus = src?.source?.status;
  return (
    <div className="space-y-4">
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <Card title="Fonte de dados" right={<Btn onClick={() => void run('Validar fonte', '/api/admin/source/validate')}>Validar fonte (1 crédito)</Btn>}>
        {src ? (
          <div className="space-y-2 text-sm">
            <div>Status: <Badge kind={srcStatus === 'ok' ? 'ok' : srcStatus === 'unavailable' ? 'bad' : 'warn'}>{srcStatus}</Badge> · validada em {dt(src.source.validated_at)} · último OK {dt(src.source.last_ok_at)}</div>
            <div>Chave de API configurada no servidor: <b>{src.apiKeyConfigured ? 'sim' : 'NÃO'}</b> · créditos hoje: <b>{src.creditsToday}/{src.dailyCreditBudget}</b></div>
            {src.source.last_error && <div className="text-down">Último erro: {src.source.last_error}</div>}
            {report && <Table head={['Verificação', 'OK', 'Obrigatória', 'Detalhe']} rows={report.checks.map((c: J) => [c.name, c.ok ? <Badge kind="ok">sim</Badge> : <Badge kind={c.required ? 'bad' : 'warn'}>não</Badge>, c.required ? 'sim' : 'não', c.detail])} />}
            <details><summary className="cursor-pointer text-muted">Últimas execuções agendadas e lacunas</summary>
              <Table head={['#', 'Tipo', 'Modo', 'Início', 'Status', 'Candles novos', 'Detalhe']} rows={src.runs.map((r: J) => [r.id, r.kind, r.mode, dt(r.started_at), r.status, r.candles_new, r.detail ?? ''])} />
              <Table head={['De', 'Até', 'Faltando', 'Tipo']} rows={src.gaps.map((g: J) => [dt(g.from_ts), dt(g.to_ts), g.missing_candles, g.kind === 'expected' ? 'mercado fechado' : 'inesperado'])} empty="Nenhuma lacuna registrada." />
            </details>
          </div>
        ) : <p className="text-muted">Carregando…</p>}
      </Card>

      <Card title="Controle do simulador">
        <div className="flex flex-wrap gap-2">
          <Btn kind="gold" onClick={() => void run('Ligar simulação', '/api/admin/simulator/enable')}>Ligar simulação</Btn>
          <Btn onClick={() => void run('Desligar simulação', '/api/admin/simulator/disable')}>Desligar</Btn>
          <Btn kind="danger" onClick={() => void run('Pausa imediata (desarma a IA)', '/api/admin/simulator/pause')}>Pausa imediata</Btn>
          <Btn onClick={() => void run('Retomar entradas', '/api/admin/simulator/resume')}>Retomar entradas</Btn>
          <Btn kind="danger" onClick={() => { const v = prompt('Isto abre uma nova época e zera o capital virtual (histórico antigo é mantido). Digite RESET para confirmar.'); if (v === 'RESET') void run('Reiniciar simulação', '/api/admin/simulator/reset', { confirm: 'RESET' }); }}>Reiniciar capital</Btn>
        </div>
        <p className="mt-2 text-xs text-muted">Ligar só funciona depois que a validação da fonte passar. A pausa imediata desarma a IA e bloqueia novas entradas; posições abertas continuam sendo geridas. Retomar não rearma a IA.</p>
      </Card>

      <Card title="Nova versão dos parâmetros">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {FIELDS.map(([p, label, kind]) => (
            <label key={p} className="text-xs text-muted">{label}
              <input className="mt-1 w-full" inputMode={kind ? 'text' : 'decimal'} placeholder={String(getP(active, p) ?? 0)} value={form[p] ?? ''} onChange={(e) => setForm({ ...form, [p]: e.target.value })} />
            </label>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2"><input className="w-72 max-w-full" placeholder="Nota (por que mudou?)" value={note} onChange={(e) => setNote(e.target.value)} /><Btn kind="gold" onClick={createVersion}>Criar versão</Btn></div>
        <p className="mt-2 text-xs text-muted">A nova versão vale a partir da próxima meia-noite UTC. Operações já registradas mantêm a versão com que foram feitas. Placeholders mostram o valor atual. O capital inicial só muda ao reiniciar.</p>
      </Card>

      <AiAdmin onMsg={setMsg} />

      <Card title="Dados históricos reais e backtest">
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2"><span className="w-28 text-muted">Backfill</span><input type="date" value={bf.from} onChange={(e) => setBf({ ...bf, from: e.target.value })} /><input type="date" value={bf.to} onChange={(e) => setBf({ ...bf, to: e.target.value })} /><Btn onClick={() => void run('Backfill', '/api/admin/backfill', bf)}>Buscar candles (até 3 dias)</Btn></div>
          <div className="flex flex-wrap items-center gap-2"><span className="w-28 text-muted">Backtest</span><input type="date" value={bt.from} onChange={(e) => setBt({ ...bt, from: e.target.value })} /><input type="date" value={bt.to} onChange={(e) => setBt({ ...bt, to: e.target.value })} /><Btn onClick={createBacktest}>Criar backtest</Btn></div>
          <label className="flex items-start gap-2 text-xs text-muted"><input type="checkbox" checked={btAiQuantitative} onChange={(e) => setBtAiQuantitative(e.target.checked)} className="mt-0.5 accent-[#d4af37]" /><span><b className="text-gold">Testar IA quantitativa M1</b> — replay da regra de candles, com custos, limites e bloqueio das notícias cadastradas. Não reproduz o LLM externo nem decisões históricas que não foram gravadas.</span></label>
          <p className="text-xs text-muted">Usa apenas candles reais já armazenados. A execução avança em ciclos agendados; acompanhe o progresso e resultado em Validação.</p>
        </div>
      </Card>

      <Card title="Logs (sem dados sensíveis)" right={<Btn onClick={() => void refresh()}>Atualizar</Btn>}>
        <Table head={['Horário', 'Nível', 'Evento', 'Mensagem']} rows={logs.map((l) => [dt(l.ts), <Badge kind={l.level === 'error' ? 'bad' : l.level === 'warn' ? 'warn' : 'off'}>{l.level}</Badge>, l.event, <span className="whitespace-normal">{l.message}</span>])} empty="Sem logs." />
      </Card>
      <div><Btn onClick={onLogout}>Sair</Btn></div>
    </div>
  );
}

export default function Settings() {
  const st = useApi<J>('/api/settings');
  const [authed, setAuthed] = useState(false);
  useEffect(() => { if (!getToken()) return; api('/api/admin/whoami', { admin: true }).then(() => setAuthed(true)).catch(() => setToken('')); }, []);
  const logout = useCallback(() => { setToken(''); setAuthed(false); }, []);
  return (
    <div className="space-y-4">
      <Async state={st}>
        {st.data && (
          <>
            <Card title="Parâmetros ativos (somente leitura)">
              <div className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
                {FIELDS.map(([p, label]) => <div key={p} className="flex justify-between border-b border-edge/40 py-1"><span className="text-muted">{label}</span><b className="num">{String(getP(st.data!.active, p))}</b></div>)}
                <div className="flex justify-between border-b border-edge/40 py-1"><span className="text-muted">Capital virtual inicial</span><b className="num">US$ {num(st.data.simulator.initialCapital, 0)}</b></div>
                <div className="flex justify-between border-b border-edge/40 py-1"><span className="text-muted">Contrato (oz/lote)</span><b className="num">{st.data.active.instrument.contractOz}</b></div>
              </div>
              <p className="mt-2 text-xs text-muted">Simulador: {st.data.simulator.enabled ? 'ligado' : 'desligado'}{st.data.simulator.paused ? ' · entradas pausadas' : ''} · IA: {st.data.simulator.aiArmed ? 'armada' : 'desarmada'} · época {st.data.simulator.epoch} · créditos da fonte hoje: {st.data.limits.creditsToday}/{st.data.limits.dailyCreditBudget}</p>
            </Card>
            <Card title="Versões da estratégia">
              <Table head={['Versão', 'Vale a partir de', 'Criada em', 'Por', 'Nota']} rows={st.data.versions.map((v: J) => [`v${v.version}`, dt(v.effectiveFromTime), dt(v.createdAt), v.createdBy ?? 'sistema', v.note ?? ''])} />
            </Card>
            {authed ? <Admin active={st.data.active} onChanged={st.reload} onLogout={logout} /> : <Login onDone={() => setAuthed(true)} />}
          </>
        )}
      </Async>
    </div>
  );
}
