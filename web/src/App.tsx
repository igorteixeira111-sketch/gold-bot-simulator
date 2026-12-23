import { useEffect, useState } from 'react';
import type React from 'react';
import { API_URL } from './api';
import ChartPage from './pages/ChartPage';
import Dashboard from './pages/Dashboard';
import Reports from './pages/Reports';
import Settings from './pages/Settings';
import Trades from './pages/Trades';
import Validation from './pages/Validation';
import { Notice } from './components/ui';

const ROUTES: [string, string, () => React.JSX.Element][] = [
  ['dashboard', 'Dashboard', Dashboard], ['grafico', 'Gráfico', ChartPage], ['operacoes', 'Operações', Trades],
  ['relatorios', 'Relatórios', Reports], ['validacao', 'Validação', Validation], ['configuracoes', 'Configurações', Settings],
];
const current = () => (location.hash.replace(/^#\/?/, '') || 'dashboard');

export default function App() {
  const [route, setRoute] = useState(current());
  useEffect(() => { const f = () => setRoute(current()); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f); }, []);
  const Page = (ROUTES.find((r) => r[0] === route) ?? ROUTES[0])[2];
  return (
    <div className="mx-auto max-w-7xl px-3 pb-10 sm:px-6">
      <header className="sticky top-0 z-10 -mx-3 mb-4 border-b border-edge bg-ink/90 px-3 py-3 backdrop-blur sm:-mx-6 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <span className="relative grid h-10 w-10 place-items-center rounded-xl border border-gold/30 bg-gold/10 text-xl font-black text-gold">Au<span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full border-2 border-ink bg-up" /></span>
            <div><div className="text-base font-bold leading-tight tracking-tight">Gold Bot <span className="text-gold">Simulator</span></div><div className="text-[10px] uppercase leading-tight tracking-[0.16em] text-muted">XAU/USD · Live virtual terminal</div></div>
          </div>
          <nav className="flex flex-wrap gap-1">
            {ROUTES.map(([k, l]) => <a key={k} href={`#/${k}`} className={`rounded-lg px-3 py-1.5 text-sm ${route === k || (k === 'dashboard' && !ROUTES.some((r) => r[0] === route)) ? 'bg-gold/15 text-gold' : 'text-muted hover:text-white'}`}>{l}</a>)}
          </nav>
        </div>
      </header>
      {!API_URL && <div className="mb-4"><Notice kind="bad">VITE_API_URL não está configurada neste build: defina-a (veja .env.example e docs/PUBLICAR.md).</Notice></div>}
      <main><Page /></main>
      <footer className="mt-10 border-t border-edge pt-4 text-xs text-muted">
        Somente pesquisa e simulação: nenhuma ordem real ou demonstrativa é enviada a corretoras. Resultados simulados não garantem resultados futuros. Gráficos: <a className="underline" href="https://www.tradingview.com/" target="_blank" rel="noreferrer">TradingView Lightweight Charts™</a>.
      </footer>
    </div>
  );
}
