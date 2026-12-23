import { useState } from 'react';
import { ApiError, api, type J } from '../api';
import { Async, Badge, Btn, Card, Notice, Table, useApi } from './ui';
import { dt, num, pct, usd } from '../fmt';

const MODE_TXT: Record<string, string> = { off: 'desligada', shadow: 'observação (não altera operações)', active: 'ATIVA (pode vetar entradas)' };

/** Cartão no Dashboard: última análise da IA e modo atual. */
export function AiCard() {
  const st = useApi<J>('/api/ai/latest', 60000);
  const ev = useApi<J>('/api/events', 300000);
  return (
    <Card title="Analista de IA (GitHub Models)">
      <Async state={st}>
        {st.data && (
          <div className="space-y-2 text-sm">
            <div>Modo: <Badge kind={st.data.mode === 'active' ? 'warn' : st.data.mode === 'off' ? 'off' : 'ok'}>{MODE_TXT[st.data.mode] ?? st.data.mode}</Badge></div>
            {st.data.latest ? (
              <>
                <div>Regime: <b>{st.data.latest.regime}</b> · Risco: <b>{st.data.latest.risk_level}</b> · Viés: <b>{st.data.latest.bias}</b> · Confiança: <b>{pct(st.data.latest.confidence * 100, 0)}</b> · Risco de notícia: <b>{st.data.latest.news_risk}</b> · Veto: <b>{st.data.latest.veto ? 'sim' : 'não'}</b></div>
                <div className="text-muted">{st.data.latest.summary}</div>
                <div className="text-xs text-muted">{st.data.latest.model} · referente a {dt(st.data.latest.as_of_ts)}</div>
              </>
            ) : <p className="text-muted">Nenhuma análise recebida ainda. Configure o workflow ai-analysis (docs/IA.md).</p>}
          </div>
        )}
      </Async>
      <Async state={ev}>
        {ev.data && <div className="mt-3"><h3 className="mb-1 text-xs text-muted">Notícias (últimos 7 / próximos 14 dias)</h3>
          <Table head={['Quando', 'Evento', 'Classe', 'Peso']} rows={ev.data.events.slice(-8).map((e: J) => [dt(e.ts_utc), e.title, e.tier, num(e.weight, 1)])} empty="Calendário vazio: importe eventos em Configurações." /></div>}
      </Async>
    </Card>
  );
}

/** Validação: avaliação forward da IA e estudo de eventos. */
export function AiValidation() {
  const ev = useApi<J>('/api/ai/evaluation');
  const study = useApi<J>('/api/events/study');
  return (
    <>
      <Card title="Avaliação da IA (somente ao vivo, contra o que aconteceu depois)">
        <Async state={ev}>
          {ev.data && (
            <div className="space-y-3 text-sm">
              <div>Análises: <b>{ev.data.totalAnalyses}</b> · avaliadas (60 min já passaram): <b>{ev.data.evaluated}</b> / mínimo {ev.data.minEvaluatedForActive} para modo ativo</div>
              <div>Acerto direcional (viés up/down): <b>{ev.data.direction.hitRate === null ? '—' : pct(ev.data.direction.hitRate * 100, 1)}</b> em {ev.data.direction.calls} chamadas · participação de altas no período (referência): <b>{ev.data.direction.baselineUpShare === null ? '—' : pct(ev.data.direction.baselineUpShare * 100, 0)}</b></div>
              <Table head={['Risco informado', 'Amostras', 'Amplitude média em 60 min']} rows={Object.entries(ev.data.riskVsRealizedRange60).map(([k, v]: [string, J]) => [k, v.n, usd(v.avgRangeUsd)])} />
              <div>Vetos em observação: <b>{ev.data.shadowVetoes.signals}</b> sinais · operações que teriam sido bloqueadas: <b>{ev.data.shadowVetoes.tradesThatWouldBeBlocked}</b> · resultado delas: <b>{usd(ev.data.shadowVetoes.pnlOfThoseTrades)}</b></div>
              <Notice kind="info">{ev.data.note}</Notice>
            </div>
          )}
        </Async>
      </Card>
      <Card title="Estudo de notícias: volatilidade depois × antes (candles reais)">
        <Async state={study}>
          {study.data && (
            <>
              <Table empty="Sem eventos com candles suficientes. Importe o calendário e faça backfill." head={['Tipo', 'Classe', 'Eventos', 'Razão de vol. (mediana)', '|Mov.| 5 min', '|Mov.| 15 min', '|Mov.| 60 min']}
                rows={study.data.byType.map((r: J) => [r.type, r.tier, r.n, num(r.medianVolRatio), usd(r.meanAbsMove5m), usd(r.meanAbsMove15m), usd(r.meanAbsMove60m)])} />
              <p className="mt-2 text-xs text-muted">{study.data.note}</p>
            </>
          )}
        </Async>
      </Card>
    </>
  );
}

const NEWS_MODE: Record<string, string> = { off: 'desligado', paper: 'virtual (papel)' };

/** Validação: livro virtual em que a IA decide logo após notícias fortes, comparado a duas regras mecânicas. */
export function NewsAiCard() {
  const st = useApi<J>('/api/news-ai', 120000);
  const row = (name: string, r: J | undefined) => [name, r?.trades ?? 0, r?.winRate == null ? '—' : pct(r.winRate * 100, 0), r?.avgR == null ? '—' : num(r.avgR, 2), r?.totalR == null ? '—' : num(r.totalR, 2)];
  return (
    <Card title="IA decide na notícia (livro virtual, em R)">
      <Async state={st}>
        {st.data && (
          <div className="space-y-3 text-sm">
            <div>Modo: <Badge kind={st.data.mode === 'off' ? 'off' : 'ok'}>{NEWS_MODE[st.data.mode] ?? st.data.mode}</Badge> · decisões registradas: <b>{st.data.decisions}</b> · sem operar: <b>{st.data.settledWithoutTrade}</b></div>
            <Table head={['Regra', 'Operações', 'Acerto', 'R médio', 'R total']} empty="Sem resultados ainda."
              rows={[row('IA', st.data.results?.ia), row('Seguir a reação (mecânica)', st.data.results?.seguirReacao), row('Contrariar a reação (mecânica)', st.data.results?.contrariarReacao)]} />
            <Table head={['Evento', 'Decisão', 'Conf.', 'Reação', 'Status', 'R da IA']} empty="Nenhuma notícia forte ocorreu desde a ativação."
              rows={(st.data.recent ?? []).map((d: J) => [`${dt(d.event_ts)} ${d.event_type}`, d.action === 'long' ? 'compra' : d.action === 'short' ? 'venda' : 'nada', d.confidence == null ? '—' : pct(d.confidence * 100, 0), d.reaction_dir ?? '—', d.status, d.ai_r == null ? '—' : num(d.ai_r, 2)])} />
            <Notice kind="info">{st.data.note}</Notice>
          </div>
        )}
      </Async>
    </Card>
  );
}


const VERDICT: Record<string, string> = { aprovada: 'aprovada', reprovada: 'reprovada', em_andamento: 'em andamento' };

/** Portas de decisão da simulação ao vivo: critérios fixados antes dos resultados. */
export function GatesCard() {
  const st = useApi<J>('/api/gates', 120000);
  return (
    <Card title="Portas de decisão (simulação ao vivo)">
      <Async state={st}>
        {st.data && (
          <div className="space-y-3 text-sm">
            <div>Veredito: <Badge kind={st.data.verdict === 'aprovada' ? 'ok' : st.data.verdict === 'reprovada' ? 'bad' : 'warn'}>{VERDICT[st.data.verdict] ?? st.data.verdict}</Badge> · operações: <b>{st.data.stats?.n ?? 0}</b> · R médio líquido: <b>{st.data.stats?.meanR == null ? '—' : num(st.data.stats.meanR, 2)}</b> · t: <b>{st.data.stats?.t == null ? '—' : num(st.data.stats.t, 2)}</b></div>
            <Table head={['Critério', 'Situação', 'Detalhe']} empty="—"
              rows={(st.data.gates ?? []).map((g: J) => [g.label, g.status, g.detail])} />
            <div>Sharpe deflacionado: <b>{st.data.deflatedSharpe?.value == null ? 'amostra curta' : num(st.data.deflatedSharpe.value, 2)}</b> (pelo menos {st.data.deflatedSharpe?.trialsAtLeast} tentativa(s) conhecida(s)). Abaixo de 0,5 equivale a sorte.</div>
            <Notice kind="info">{st.data.note}</Notice>
          </div>
        )}
      </Async>
    </Card>
  );
}

const SAMPLE = '[{"type":"FOMC","title":"Decisão do FOMC","ts_utc":"2026-12-09T19:00:00Z","tier":"A"}]';

/** Configurações: modo da IA, token do analista e importação do calendário. */
export function AiAdmin({ onMsg }: { onMsg: (m: { kind: 'info' | 'bad'; text: string }) => void }) {
  const [json, setJson] = useState(SAMPLE);
  const [token, setToken] = useState('');
  const post = async (path: string, body: unknown, ok: string) => {
    try { const r = await api(path, { method: 'POST', admin: true, body }); onMsg({ kind: 'info', text: ok }); return r; }
    catch (e) { const d = e instanceof ApiError && Array.isArray(e.details) ? ` — ${(e.details as string[]).join('; ')}` : ''; onMsg({ kind: 'bad', text: `${(e as Error).message}${d}` }); }
  };
  return (
    <Card title="IA e notícias">
      <div className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-28 text-muted">Modo da IA</span>
          <Btn onClick={() => void post('/api/admin/ai/mode', { mode: 'off' }, 'IA desligada.')}>Desligada</Btn>
          <Btn kind="gold" onClick={() => void post('/api/admin/ai/mode', { mode: 'shadow' }, 'IA em observação.')}>Observação (padrão)</Btn>
          <Btn kind="danger" onClick={() => { if (prompt('O veto da IA passará a bloquear entradas. Digite ACTIVATE_AI para confirmar.') === 'ACTIVATE_AI') void post('/api/admin/ai/mode', { mode: 'active', confirm: 'ACTIVATE_AI' }, 'IA ativa.'); }}>Ativa (exige 100 análises avaliadas)</Btn>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-28 text-muted">IA nas notícias</span>
          <Btn onClick={() => void post('/api/admin/news-ai/mode', { mode: 'off' }, 'IA nas notícias desligada.')}>Desligada</Btn>
          <Btn kind="gold" onClick={() => void post('/api/admin/news-ai/mode', { mode: 'paper' }, 'IA nas notícias em modo virtual.')}>Virtual (padrão)</Btn>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-28 text-muted">Token do analista</span>
          <Btn onClick={() => void post('/api/admin/ai/analyst-token', {}, 'Token gerado (o anterior foi revogado).').then((r) => r && setToken((r as J).token))}>Gerar / girar token</Btn>
          {token && <code className="break-all rounded bg-navy/60 p-1 text-xs">{token}</code>}
        </div>
        {token && <Notice kind="warn">Copie agora e salve como secret ANALYST_TOKEN no GitHub. Ele só envia análises e o calendário, e não aparece de novo.</Notice>}
        <div>
          <div className="mb-1 text-muted">Importar calendário (JSON: type, title, ts_utc, tier A/B/C/D; actual/consensus/prior opcionais)</div>
          <textarea className="h-28 w-full font-mono text-xs" value={json} onChange={(e) => setJson(e.target.value)} />
          <Btn onClick={() => { try { void post('/api/admin/events', { events: JSON.parse(json) }, 'Calendário importado.'); } catch { onMsg({ kind: 'bad', text: 'JSON inválido.' }); } }}>Importar eventos</Btn>
          <p className="mt-1 text-xs text-muted">Datas e horários devem vir de fonte oficial (BLS, Fed, BEA). Nada é inventado pelo app. Classe A bloqueia entradas de 15 min antes a 30 min depois.</p>
        </div>
      </div>
    </Card>
  );
}
