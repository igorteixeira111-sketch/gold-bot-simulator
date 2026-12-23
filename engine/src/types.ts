export type Side = 'long' | 'short';
export const HARD_RISK_PER_TRADE_PCT = 0.5;
export const HARD_MAX_ENTRIES_PER_DAY = 50;

/** Candle M1 FECHADO. ts = início do minuto em segundos UTC. */
export interface Candle {
  ts: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null; // forex/spot não tem volume real: null (nunca inventado)
}

export interface Instrument {
  symbol: string;
  contractOz: number; // onças por 1 lote
  minLot: number;
  lotStep: number;
}

/** Custos SIMULADOS (estimados). Spread é o spread cheio em USD/oz; cada lado paga metade. */
export interface Costs {
  spreadUsd: number;
  slippageUsd: number; // por lado, em USD/oz, aplicado a ordens a mercado e stops
  commissionPerLotUsd: number; // por lote e por lado
  financingPerLotNightUsd: number; // por lote e por noite carregada
}

export interface StrategyParams {
  rangeStart: string; // "HH:MM" UTC
  rangeEnd: string; // início do período de entradas
  entryEnd: string;
  closeAt: string; // encerramento programado
  emaPeriod: number;
  atrPeriod: number;
  stopAtrMin: number;
  stopAtrMax: number;
  rr: number;
  breakoutBufferUsd: number;
  /** Opcional (padrão desligado). Depois de uma operação fechada, permite novo sinal na mesma janela, desde que o preço volte a fechar dentro da faixa e rompa de novo. Limitado por risk.maxEntriesPerDay. */
  rearm?: boolean;
  minRangeCandles: number;
  allowLong: boolean;
  allowShort: boolean;
  /** Filtros v2 (opcionais; ausentes/0 = desligados, preservando o comportamento da v1). */
  filters?: StrategyFilters;
}

export interface StrategyFilters {
  /** H2: só opera se a altura da faixa >= fator × mediana das últimas faixas válidas (0 = desligado). */
  minRangeVsMedian?: number;
  /** Quantas faixas anteriores entram na mediana (padrão 20). Exige ao menos 10 faixas no histórico. */
  rangeHistoryDays?: number;
  /** H4: não entra se o custo estimado de ida e volta > este múltiplo da distância do stop (R). 0 = desligado. */
  maxCostR?: number;
}

export interface RiskParams {
  initialCapital: number;
  riskPerTradePct: number;
  /** Omit to disable the daily-loss halt. The quantitative AI uses no daily halt. */
  maxDailyLossPct?: number;
  maxEntriesPerDay: number;
  maxExposurePct: number; // nocional máximo / patrimônio
  leverage: number; // margem simulada = nocional / alavancagem
  /** Opcional. Se o lote mínimo exceder o risco por operação, opera o lote mínimo desde que o risco real fique até este % do patrimônio. Ausente = recusa (size_below_min). */
  minLotMaxRiskPct?: number;
}

export interface EngineConfig {
  versionId: number;
  instrument: Instrument;
  strategy: StrategyParams;
  risk: RiskParams;
  costs: Costs;
  equityEvery: number; // grava snapshot de patrimônio a cada N candles
}

export interface Position {
  tradeId: string;
  versionId: number;
  side: Side;
  lots: number;
  entryTs: number;
  entrySeries: number;
  entryFill: number;
  stop: number;
  target: number;
  riskUsd: number;
  equityAtEntry: number;
  commissionIn: number;
  slippageIn: number;
  entryReason: string;
  signalTs: number;
  atrEntry: number;
  rangeHi: number;
  rangeLo: number;
}

export type PendingOrder =
  | { kind: 'entry'; side: Side; signalTs: number; stopDist: number; targetDist: number; reason: string; atr: number; rangeHi: number; rangeLo: number }
  | { kind: 'exit'; signalTs: number; reason: string };

export interface RangeState {
  hi: number | null;
  lo: number | null;
  count: number;
  final: boolean;
  valid: boolean;
}

export interface IndState {
  n: number;
  emaSeed: number[];
  ema: number | null;
  trSeed: number[];
  atr: number | null;
  prevClose: number | null;
}

export interface SimState {
  v: 1;
  lastTs: number | null;
  lastClose: number | null;
  balance: number;
  peakEquity: number;
  maxDrawdownPct: number;
  position: Position | null;
  pending: PendingOrder | null;
  day: string | null;
  dayStartEquity: number;
  entriesToday: number;
  haltedToday: boolean;
  signalDone: boolean;
  /** Rearme após operação: aguarda um fechamento dentro da faixa antes de aceitar novo sinal. Ausente em estados antigos. */
  rearmWait?: boolean;
  range: RangeState;
  ind: IndState;
  /** Alturas das últimas faixas válidas (mais antiga primeiro). Ausente em estados antigos. */
  rangeHist?: number[];
}

export interface ClosedTrade {
  id: string;
  versionId: number;
  side: Side;
  lots: number;
  entryTs: number;
  exitTs: number;
  entryPrice: number; // preço executado (já com spread/slippage)
  exitPrice: number;
  entrySeries: number; // preço da série de dados no momento da execução
  exitSeries: number;
  stop: number;
  target: number;
  costSpread: number;
  costSlippage: number;
  costCommission: number;
  costFinancing: number;
  pnlGross: number; // antes dos custos
  pnlNet: number; // depois dos custos
  pnlPct: number; // sobre o patrimônio na entrada
  riskUsd: number;
  entryReason: string;
  exitReason: string;
  atrEntry: number;
  rangeHi: number;
  rangeLo: number;
  ambiguous: boolean; // SL e TP no mesmo candle: regra conservadora (stop primeiro)
}

export type EngineEvent =
  | { type: 'signal'; ts: number; side: Side; status: 'acted' | 'suppressed'; reason: string; shadow?: string; costR?: number; ai?: { pattern: string; reason: string; confidence: number }; numeric?: { signalCode: -1 | 1; pattern: string; score: number; bodyRatio: number; closeLocation: number; breakoutStrength: number; directionMatched: boolean; impulseAtr: number }; evaluation: SignalEvaluation; price: number; stopDist: number; targetDist: number; ema: number; atr: number; rangeHi: number; rangeLo: number }
  | { type: 'quant_signal'; ts: number; signalCode: -1 | 0 | 1; pattern: string; score: number; bodyRatio: number; closeLocation: number; breakoutStrength: number; directionMatched: boolean; impulseAtr: number; reason: string }
  | { type: 'order'; ts: number; kind: 'entry' | 'exit'; side: Side | null; status: 'created' | 'filled' | 'cancelled'; reason: string; signalTs: number; price?: number; lots?: number }
  | { type: 'trade_open'; ts: number; position: Position }
  | { type: 'trade_close'; ts: number; trade: ClosedTrade }
  | { type: 'risk'; ts: number; kind: string; detail: Record<string, unknown> }
  | { type: 'anomaly'; ts: number; kind: string; detail: Record<string, unknown> }
  | { type: 'equity'; ts: number; balance: number; equity: number; drawdownPct: number; exposurePct: number };

export interface StepOptions {
  /** false = só atualiza indicadores e gerencia posição aberta; nenhuma nova entrada. */
  entriesAllowed: boolean;
  suppressReason?: string; // 'stale' | 'recovery' | 'paused' ...
  /** Janela de notícias de alto impacto: o sinal do dia é descartado (motivo 'news_blackout'). */
  blackout?: boolean;
  /** Veto da IA. 'active' bloqueia a entrada; 'shadow' só registra o que teria feito (campo shadow no sinal). */
  aiVeto?: { veto: boolean; mode: 'shadow' | 'active'; reason: string };
  /** Direção sugerida pela IA; em modo active substitui o gatilho mecânico, não os controles de risco. */
  aiTrade?: { mode: 'shadow' | 'active'; side: Side | null; pattern: string; reason: string; confidence: number };
  aiMode?: 'off' | 'shadow' | 'active';
  aiArmed?: boolean;
  numericAnalysis?: boolean;
  slippageMultiplier?: number;
}

export interface SignalEvaluation {
  evaluator: 'quantitative_m1' | 'range_breakout';
  aiMode: 'off' | 'shadow' | 'active';
  aiArmed: boolean;
  candle: { open: number; high: number; low: number; close: number };
  setup: {
    side: Side;
    rangeHigh: number;
    rangeLow: number;
    breakoutBufferUsd: number;
    breakoutLevel: number;
    ema: number;
    emaConfirmed: boolean;
  };
  numeric: {
    pattern: string;
    score: number;
    bodyRatio: number;
    closeLocation: number;
    breakoutStrength: number;
    directionMatched: boolean;
    impulseAtr: number;
    accepted: boolean;
    reason: string;
    thresholds: { minBodyRatio: number; minCloseLocation: number; minScore: number; maxImpulseAtr: number };
  } | null;
  externalAi: {
    decision: Side | null;
    pattern: string;
    reason: string;
    confidence: number;
    veto: { active: boolean; reason: string } | null;
  } | null;
  controls: {
    entriesAllowed: boolean;
    newsBlackout: boolean;
    costR: number;
    maxCostR: number;
    entriesToday: number;
    maxEntriesPerDay: number;
    outcome: 'entry_created' | 'suppressed';
    reason: string;
  };
}

export interface StepOutput {
  state: SimState;
  events: EngineEvent[];
}
