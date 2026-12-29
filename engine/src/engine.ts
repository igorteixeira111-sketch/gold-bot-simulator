import type {
  Candle, ClosedTrade, EngineConfig, EngineEvent, PendingOrder, Position, Side, SignalEvaluation, SimState, StepOptions, StepOutput,
} from './types';
import { HARD_MAX_ENTRIES_PER_DAY, HARD_RISK_PER_TRADE_PCT } from './types';
import { dayKey, hm, minuteOfDay } from './time';
import { indReady, newInd, updateInd } from './indicators';
import { validateCandle } from './validate';

/*
 * Regras de execução (documentadas em docs/STRATEGY.md):
 *  - só candles FECHADOS; o sinal nasce no fechamento do candle t;
 *  - a ordem é executada no OPEN do candle t+1 (contíguo). Se t+1 não for contíguo, a ordem expira;
 *  - preços da série são tratados como "mid"; compra paga ask = mid + spread/2 + slippage, venda recebe bid = mid - spread/2 - slippage;
 *  - Stop e Take Profit são avaliados com os extremos do candle contra bid/ask; se ambos forem atingidos no mesmo candle, vale o STOP;
 *  - gaps: se o open já ultrapassa stop/alvo, a execução é no open (pior caso para o stop);
 *  - nada passa a noite: encerramento a mercado no primeiro open >= closeAt (ou no primeiro candle de um novo dia).
 */

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
const NUMERIC_THRESHOLDS = { minBodyRatio: 0.55, minCloseLocation: 0.7, minScore: 0.75, maxImpulseAtr: 2.5 } as const;

function median(a: number[]): number {
  const b = [...a].sort((x, y) => x - y);
  const m = Math.floor(b.length / 2);
  return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
}

function numericCandleScore(c: Candle, side: Side | null, boundary: number, atr: number) {
  const candleRange = c.high - c.low;
  if (candleRange <= 0 || atr <= 0 || side === null) {
    return { signalCode: 0 as const, pattern: 'none', score: 0, bodyRatio: 0, closeLocation: 0, breakoutStrength: 0, directionMatched: false, impulseAtr: 0, reason: 'no_breakout' };
  }
  const bodyRatio = Math.abs(c.close - c.open) / candleRange;
  const closeRaw = (c.close - c.low) / candleRange;
  const closeLocation = side === 'long' ? closeRaw : 1 - closeRaw;
  const breakoutDistance = side === 'long' ? c.close - boundary : boundary - c.close;
  const breakoutStrength = Math.min(1, Math.max(0, breakoutDistance / (atr * 0.25)));
  const impulseAtr = candleRange / atr;
  const directionMatches = side === 'long' ? c.close > c.open : c.close < c.open;
  const score = 0.4 * bodyRatio + 0.3 * closeLocation + 0.3 * breakoutStrength;
  let reason = 'confirmed';
  if (!directionMatches) reason = 'candle_direction_mismatch';
  else if (bodyRatio < NUMERIC_THRESHOLDS.minBodyRatio) reason = 'small_candle_body';
  else if (closeLocation < NUMERIC_THRESHOLDS.minCloseLocation) reason = 'weak_close';
  else if (impulseAtr > NUMERIC_THRESHOLDS.maxImpulseAtr) reason = 'oversized_candle';
  else if (score < NUMERIC_THRESHOLDS.minScore) reason = 'low_score';
  const accepted = reason === 'confirmed';
  return {
    signalCode: accepted ? (side === 'long' ? 1 : -1) as -1 | 1 : 0 as const,
    pattern: accepted ? side === 'long' ? 'bullish_momentum_candle' : 'bearish_momentum_candle' : 'none',
    score: r6(score), bodyRatio: r6(bodyRatio), closeLocation: r6(closeLocation),
    breakoutStrength: r6(breakoutStrength), directionMatched: directionMatches, impulseAtr: r6(impulseAtr), reason,
  };
}

export function newState(cfg: EngineConfig): SimState {
  return {
    v: 1,
    lastTs: null,
    lastClose: null,
    balance: cfg.risk.initialCapital,
    peakEquity: cfg.risk.initialCapital,
    maxDrawdownPct: 0,
    position: null,
    pending: null,
    day: null,
    dayStartEquity: cfg.risk.initialCapital,
    entriesToday: 0,
    haltedToday: false,
    signalDone: false,
    range: { hi: null, lo: null, count: 0, final: false, valid: false },
    ind: newInd(),
  };
}

/** Patrimônio marcado a mercado (liquidação ao bid/ask, sem slippage). */
export function markEquity(cfg: EngineConfig, s: SimState, price: number | null): number {
  const p = s.position;
  if (!p || price === null) return s.balance;
  const hs = cfg.costs.spreadUsd / 2;
  const oz = p.lots * cfg.instrument.contractOz;
  const liq = p.side === 'long' ? price - hs : price + hs;
  const gross = p.side === 'long' ? (liq - p.entryFill) * oz : (p.entryFill - liq) * oz;
  return s.balance + gross;
}

export function exposurePct(cfg: EngineConfig, s: SimState, price: number | null, equity: number): number {
  if (!s.position || price === null || equity <= 0) return 0;
  return ((s.position.lots * cfg.instrument.contractOz * price) / equity) * 100;
}

const floorStep = (x: number, step: number) => Math.floor(x / step + 1e-9) * step;

function nightsBetween(a: number, b: number): number {
  const da = Date.UTC(+dayKey(a).slice(0, 4), +dayKey(a).slice(5, 7) - 1, +dayKey(a).slice(8, 10));
  const db = Date.UTC(+dayKey(b).slice(0, 4), +dayKey(b).slice(5, 7) - 1, +dayKey(b).slice(8, 10));
  return Math.max(0, Math.round((db - da) / 86400000));
}

function closeTrade(
  cfg: EngineConfig, s: SimState, ts: number, exitSeries: number, reason: string,
  slippedExit: boolean, ambiguous: boolean, events: EngineEvent[], slippageUsd: number,
): void {
  const p = s.position!;
  const hs = cfg.costs.spreadUsd / 2;
  const slip = slippedExit ? slippageUsd : 0;
  const oz = p.lots * cfg.instrument.contractOz;
  const dir = p.side === 'long' ? 1 : -1;
  const exitFill = p.side === 'long' ? exitSeries - hs - slip : exitSeries + hs + slip;
  const commissionOut = cfg.costs.commissionPerLotUsd * p.lots;
  const financing = cfg.costs.financingPerLotNightUsd * p.lots * nightsBetween(p.entryTs, ts);
  const priceNet = dir * (exitFill - p.entryFill) * oz;
  s.balance = r6(s.balance + priceNet - commissionOut - financing);
  const pnlNet = r6(priceNet - p.commissionIn - commissionOut - financing);
  const pnlGross = r6(dir * (exitSeries - p.entrySeries) * oz);
  const trade: ClosedTrade = {
    id: p.tradeId, versionId: p.versionId, side: p.side, lots: p.lots,
    entryTs: p.entryTs, exitTs: ts,
    entryPrice: r6(p.entryFill), exitPrice: r6(exitFill), entrySeries: p.entrySeries, exitSeries: r6(exitSeries),
    stop: r6(p.stop), target: r6(p.target),
    costSpread: r6(2 * hs * oz), costSlippage: r6((p.slippageIn + slip) * oz),
    costCommission: r6(p.commissionIn + commissionOut), costFinancing: r6(financing),
    pnlGross, pnlNet, pnlPct: r6((pnlNet / p.equityAtEntry) * 100), riskUsd: r6(p.riskUsd),
    entryReason: p.entryReason, exitReason: reason, atrEntry: r6(p.atrEntry),
    rangeHi: p.rangeHi, rangeLo: p.rangeLo, ambiguous,
  };
  s.position = null;
  events.push({ type: 'trade_close', ts, trade });
  if (cfg.strategy.rearm && s.entriesToday < cfg.risk.maxEntriesPerDay && !s.haltedToday) {
    s.signalDone = false;
    s.rearmWait = true;
  }
}

/** Executa a ordem de entrada pendente no open do candle c. */
function fillEntry(cfg: EngineConfig, s: SimState, c: Candle, o: Extract<PendingOrder, { kind: 'entry' }>, events: EngineEvent[], slippageUsd: number): void {
  const cancel = (reason: string) => {
    events.push({ type: 'order', ts: c.ts, kind: 'entry', side: o.side, status: 'cancelled', reason, signalTs: o.signalTs });
  };
  const m = minuteOfDay(c.ts);
  if (m >= hm(cfg.strategy.closeAt)) return cancel('after_close_time');
  if (s.haltedToday) return cancel('daily_loss_halt');
  if (s.entriesToday >= Math.min(cfg.risk.maxEntriesPerDay, HARD_MAX_ENTRIES_PER_DAY)) return cancel('max_entries');
  const hs = cfg.costs.spreadUsd / 2;
  const slip = slippageUsd;
  const fill = o.side === 'long' ? c.open + hs + slip : c.open - hs - slip;
  const equity = s.balance; // sem posição aberta: patrimônio = saldo
  const oz1 = cfg.instrument.contractOz;
  if (!(equity > 0)) return cancel('insufficient_equity');
  const riskUsd = (equity * Math.min(cfg.risk.riskPerTradePct, HARD_RISK_PER_TRADE_PCT)) / 100;
  const perLotRisk = (o.stopDist + hs + slip) * oz1; // perda por lote se o stop for atingido, com custos de saída
  const byRisk = riskUsd / perLotRisk;
  const byExposure = (equity * cfg.risk.maxExposurePct) / 100 / (fill * oz1);
  const byMargin = (equity * cfg.risk.leverage) / (fill * oz1);
  let lots = r6(floorStep(Math.min(byRisk, byExposure, byMargin), cfg.instrument.lotStep));
  if (lots < cfg.instrument.minLot - 1e-12 && cfg.risk.minLotMaxRiskPct !== undefined) {
    // Política opcional e explícita: opera o lote mínimo se o risco REAL dele couber no teto configurado (e a exposição/margem permitirem).
    const realRiskPct = ((cfg.instrument.minLot * perLotRisk) / equity) * 100;
    const maxMinLotRiskPct = Math.min(cfg.risk.minLotMaxRiskPct, HARD_RISK_PER_TRADE_PCT);
    if (realRiskPct <= maxMinLotRiskPct && cfg.instrument.minLot <= Math.min(byExposure, byMargin) + 1e-12) {
      lots = cfg.instrument.minLot;
      events.push({ type: 'risk', ts: c.ts, kind: 'min_lot_risk_override', detail: { realRiskPct, configuredRiskPct: cfg.risk.riskPerTradePct, capMaxPct: cfg.risk.minLotMaxRiskPct } });
    }
  }
  if (lots < cfg.instrument.minLot - 1e-12) {
    events.push({ type: 'risk', ts: c.ts, kind: 'size_below_min', detail: { byRisk, byExposure, byMargin, minLot: cfg.instrument.minLot } });
    return cancel('size_below_min');
  }
  const commissionIn = cfg.costs.commissionPerLotUsd * lots;
  const dir = o.side === 'long' ? 1 : -1;
  const stop = fill - dir * o.stopDist;
  const target = fill + dir * o.stopDist * cfg.strategy.rr;
  s.balance = r6(s.balance - commissionIn);
  s.entriesToday += 1;
  const pos: Position = {
    tradeId: `T${cfg.versionId}-${c.ts}`, versionId: cfg.versionId, side: o.side, lots,
    entryTs: c.ts, entrySeries: c.open, entryFill: r6(fill), stop: r6(stop), target: r6(target),
    riskUsd: lots * o.stopDist * oz1, equityAtEntry: equity, commissionIn, slippageIn: slip,
    entryReason: o.reason, signalTs: o.signalTs, atrEntry: o.atr, rangeHi: o.rangeHi, rangeLo: o.rangeLo,
  };
  s.position = pos;
  events.push({ type: 'order', ts: c.ts, kind: 'entry', side: o.side, status: 'filled', reason: o.reason, signalTs: o.signalTs, price: pos.entryFill, lots });
  events.push({ type: 'trade_open', ts: c.ts, position: pos });
}

/** Processa UM candle fechado, em ordem cronológica. Função pura: devolve novo estado e eventos. */
export function step(cfg: EngineConfig, prev: SimState, c: Candle, opts: StepOptions): StepOutput {
  const events: EngineEvent[] = [];
  const problems = validateCandle(c);
  if (problems.length) {
    events.push({ type: 'anomaly', ts: c.ts, kind: 'invalid_candle', detail: { problems } });
    return { state: prev, events };
  }
  if (prev.lastTs !== null && c.ts <= prev.lastTs) {
    events.push({ type: 'anomaly', ts: c.ts, kind: c.ts === prev.lastTs ? 'duplicate_candle' : 'out_of_order_candle', detail: { lastTs: prev.lastTs } });
    return { state: prev, events };
  }
  const s: SimState = structuredClone(prev);
  const st = cfg.strategy;
  const hs = cfg.costs.spreadUsd / 2;
  const slippageMultiplier = Number.isFinite(opts.slippageMultiplier) && (opts.slippageMultiplier ?? 1) >= 1
    ? opts.slippageMultiplier ?? 1 : 1;
  const slippageUsd = cfg.costs.slippageUsd * slippageMultiplier;
  const m = minuteOfDay(c.ts);
  const closeM = hm(st.closeAt);
  const day = dayKey(c.ts);
  const rolled = s.day !== day;

  // gap temporal em relação ao último candle processado
  const missing = s.lastTs === null ? 0 : (c.ts - s.lastTs) / 60 - 1;
  if (missing > 0) events.push({ type: 'anomaly', ts: c.ts, kind: 'data_gap', detail: { missing, fromTs: s.lastTs } });

  if (rolled) {
    s.day = day;
    s.entriesToday = 0;
    s.haltedToday = false;
    s.signalDone = false;
    s.rearmWait = false;
    s.range = { hi: null, lo: null, count: 0, final: false, valid: false };
  }

  // ordem de entrada só vale se o candle for contíguo ao do sinal
  if (s.pending?.kind === 'entry' && c.ts !== s.pending.signalTs + 60) {
    events.push({ type: 'order', ts: c.ts, kind: 'entry', side: s.pending.side, status: 'cancelled', reason: 'expired_gap', signalTs: s.pending.signalTs });
    s.pending = null;
  }

  // 1) encerramento por horário (ou posição carregada de outro dia): a mercado no open
  if (s.position && (m >= closeM || dayKey(s.position.entryTs) !== day)) {
    const reason = m >= closeM ? 'time_close' : 'time_close_late';
    closeTrade(cfg, s, c.ts, c.open, reason, true, false, events, slippageUsd);
    s.pending = null;
  }
  if (s.pending?.kind === 'entry' && m >= closeM) {
    events.push({ type: 'order', ts: c.ts, kind: 'entry', side: s.pending.side, status: 'cancelled', reason: 'after_close_time', signalTs: s.pending.signalTs });
    s.pending = null;
  }
  if (rolled) s.dayStartEquity = markEquity(cfg, s, s.lastClose === null ? null : c.open);

  // 2) ordem pendente executa no open deste candle
  const pend = s.pending;
  s.pending = null;
  if (pend?.kind === 'exit' && s.position) {
    events.push({ type: 'order', ts: c.ts, kind: 'exit', side: null, status: 'filled', reason: pend.reason, signalTs: pend.signalTs, price: c.open });
    closeTrade(cfg, s, c.ts, c.open, pend.reason, true, false, events, slippageUsd);
  } else if (pend?.kind === 'entry') {
    if (s.position) {
      events.push({ type: 'order', ts: c.ts, kind: 'entry', side: pend.side, status: 'cancelled', reason: 'position_open', signalTs: pend.signalTs });
    } else if (!opts.entriesAllowed) {
      events.push({ type: 'order', ts: c.ts, kind: 'entry', side: pend.side, status: 'cancelled', reason: opts.suppressReason ?? 'entries_blocked', signalTs: pend.signalTs });
    } else {
      fillEntry(cfg, s, c, pend, events, slippageUsd);
    }
  }

  // 3) stop / alvo dentro do candle (stop tem prioridade se ambos forem tocados)
  if (s.position) {
    const p = s.position;
    let stopHit: boolean, tgtHit: boolean;
    if (p.side === 'long') {
      stopHit = c.low - hs <= p.stop;
      tgtHit = c.high - hs >= p.target;
    } else {
      stopHit = c.high + hs >= p.stop;
      tgtHit = c.low + hs <= p.target;
    }
    if (stopHit) {
      const series = p.side === 'long' ? Math.min(p.stop + hs, c.open) : Math.max(p.stop - hs, c.open);
      if (tgtHit) events.push({ type: 'anomaly', ts: c.ts, kind: 'sl_tp_same_candle', detail: { rule: 'stop_first', tradeId: p.tradeId } });
      closeTrade(cfg, s, c.ts, series, 'stop_loss', true, tgtHit, events, slippageUsd);
    } else if (tgtHit) {
      const series = p.side === 'long' ? Math.max(p.target + hs, c.open) : Math.min(p.target - hs, c.open);
      closeTrade(cfg, s, c.ts, series, 'take_profit', false, false, events, slippageUsd);
    }
  }

  // 4) indicadores (com este candle já fechado)
  updateInd(s.ind, c, st.emaPeriod, st.atrPeriod);

  // 5) faixa de referência
  const rs = hm(st.rangeStart), re = hm(st.rangeEnd);
  if (m >= rs && m < re) {
    s.range.hi = s.range.hi === null ? c.high : Math.max(s.range.hi, c.high);
    s.range.lo = s.range.lo === null ? c.low : Math.min(s.range.lo, c.low);
    s.range.count += 1;
  } else if (m >= re && !s.range.final) {
    s.range.final = true;
    s.range.valid = s.range.count >= st.minRangeCandles && s.range.hi !== null;
    if (s.range.valid && s.range.hi !== null && s.range.lo !== null) {
      const hist = (s.rangeHist ??= []);
      hist.push(s.range.hi - s.range.lo);
      if (hist.length > 40) hist.shift();
    }
    if (!s.range.valid) events.push({ type: 'risk', ts: c.ts, kind: 'range_invalid', detail: { count: s.range.count, required: st.minRangeCandles } });
  }

  // 6) risco: limite diário de perda (patrimônio marcado a mercado no fechamento)
  const equity = markEquity(cfg, s, c.close);
  if (cfg.risk.maxDailyLossPct !== undefined && !s.haltedToday && s.dayStartEquity > 0 && ((s.dayStartEquity - equity) / s.dayStartEquity) * 100 >= cfg.risk.maxDailyLossPct) {
    s.haltedToday = true;
    events.push({ type: 'risk', ts: c.ts, kind: 'daily_loss_halt', detail: { dayStartEquity: s.dayStartEquity, equity } });
    const pn = s.pending as PendingOrder | null; // (TS estreita para null; o valor pode ter sido criado acima)
    if (pn?.kind === 'entry') {
      events.push({ type: 'order', ts: c.ts, kind: 'entry', side: pn.side, status: 'cancelled', reason: 'daily_loss_halt', signalTs: pn.signalTs });
      s.pending = null;
    }
    if (s.position) {
      s.pending = { kind: 'exit', signalTs: c.ts, reason: 'daily_loss' };
      events.push({ type: 'order', ts: c.ts, kind: 'exit', side: null, status: 'created', reason: 'daily_loss', signalTs: c.ts });
    }
  }

  // 7) sinal (apenas se estiver tudo em ordem)
  const ready = indReady(s.ind);
  const inWindow = m >= re && m < hm(st.entryEnd);
  const aiArmedActive = opts.aiMode === 'active' && (opts.aiArmed ?? false);
  const aiDirectSide = aiArmedActive ? opts.aiTrade?.side ?? null : null;
  const quantEligible = ready && (inWindow || aiArmedActive) && s.range.valid && s.range.hi !== null && s.range.lo !== null;
  if (s.rearmWait && quantEligible && c.close <= s.range.hi! && c.close >= s.range.lo!) s.rearmWait = false;
  let quantSide: Side | null = null;
  let quantDecision: ReturnType<typeof numericCandleScore> | null = null;
  if (quantEligible) {
    if (aiDirectSide) quantSide = aiDirectSide;
    else if (st.allowLong && c.close > s.range.hi! + st.breakoutBufferUsd && c.close > s.ind.ema!) quantSide = 'long';
    else if (st.allowShort && c.close < s.range.lo! - st.breakoutBufferUsd && c.close < s.ind.ema!) quantSide = 'short';
    const boundary = quantSide === 'long' ? s.range.hi! : quantSide === 'short' ? s.range.lo! : 0;
    quantDecision = numericCandleScore(c, quantSide, boundary, s.ind.atr!);
    if (opts.numericAnalysis) events.push({
      type: 'quant_signal', ts: c.ts, signalCode: quantDecision.signalCode, pattern: quantDecision.pattern,
      score: quantDecision.score, bodyRatio: quantDecision.bodyRatio, closeLocation: quantDecision.closeLocation,
      breakoutStrength: quantDecision.breakoutStrength, directionMatched: quantDecision.directionMatched,
      impulseAtr: quantDecision.impulseAtr, reason: quantDecision.reason,
    });
  }
  if ((inWindow || aiArmedActive) && !s.signalDone && !s.position && !s.pending && !s.haltedToday && ready) {
    const ema = s.ind.ema!, atr = s.ind.atr!;
    let side: Side | null = null;
    const aiActive = opts.aiMode === 'active' || opts.aiTrade?.mode === 'active';
    const aiArmed = opts.aiArmed ?? false;
    const numeric = quantDecision && quantDecision.signalCode !== 0 ? {
      signalCode: quantDecision.signalCode, pattern: quantDecision.pattern, score: quantDecision.score,
      bodyRatio: quantDecision.bodyRatio, closeLocation: quantDecision.closeLocation,
      breakoutStrength: quantDecision.breakoutStrength, directionMatched: quantDecision.directionMatched,
      impulseAtr: quantDecision.impulseAtr,
    } : undefined;
    if (opts.aiMode === 'shadow' || (opts.aiMode === 'active' && !aiArmed)) side = null;
    else if (opts.aiMode === 'active' && aiArmed) side = aiDirectSide ?? (s.rearmWait ? null : quantSide && numeric ? quantSide : null);
    else if (s.rearmWait) side = null;
    else if (s.range.valid && s.range.hi !== null && s.range.lo !== null && st.allowLong && c.close > s.range.hi + st.breakoutBufferUsd && c.close > ema) side = 'long';
    else if (s.range.valid && s.range.hi !== null && s.range.lo !== null && st.allowShort && c.close < s.range.lo - st.breakoutBufferUsd && c.close < ema) side = 'short';
    if (side) {
      s.signalDone = true;
      const height = s.range.valid && s.range.hi !== null && s.range.lo !== null
        ? s.range.hi - s.range.lo
        : atr * 2;
      const stopDist = Math.min(Math.max(height, st.stopAtrMin * atr), st.stopAtrMax * atr);
      const rangeHigh = s.range.hi ?? c.high;
      const rangeLow = s.range.lo ?? c.low;
      const ai = aiActive && opts.aiTrade?.side ? {
        pattern: opts.aiTrade.pattern, reason: opts.aiTrade.reason, confidence: opts.aiTrade.confidence,
      } : undefined;
      const base = { type: 'signal' as const, ts: c.ts, side, price: c.close, stopDist, targetDist: stopDist * st.rr, ema, atr, rangeHi: rangeHigh, rangeLo: rangeLow, ...(ai ? { ai } : {}) , ...(numeric ? { numeric } : {}) };
      const f = st.filters ?? {};
      const costOz = cfg.costs.spreadUsd + 2 * cfg.costs.slippageUsd + (2 * cfg.costs.commissionPerLotUsd) / cfg.instrument.contractOz;
      const costR = stopDist > 0 ? costOz / stopDist : Infinity;
      let blocked: string | null = null;
      let shadow: string | undefined;
      if (!opts.entriesAllowed) blocked = opts.suppressReason ?? 'entries_blocked';
      else if (s.entriesToday >= Math.min(cfg.risk.maxEntriesPerDay, HARD_MAX_ENTRIES_PER_DAY)) blocked = 'max_entries';
      else if ((f.minRangeVsMedian ?? 0) > 0) {
        // histórico ANTERIOR ao dia atual (a faixa de hoje já foi anexada ao fechar; exclui-se o último)
        const n = f.rangeHistoryDays ?? 20;
        const prev = (s.rangeHist ?? []).slice(0, -1).slice(-n);
        if (prev.length < 10) blocked = 'vol_filter_warmup';
        else if (height < f.minRangeVsMedian! * median(prev)) blocked = 'vol_filter';
      }
      if (!blocked && (f.maxCostR ?? 0) > 0 && costR > f.maxCostR!) blocked = 'cost_gate';
      if (!blocked && opts.blackout) blocked = 'news_blackout';
      if (!blocked && aiActive && opts.aiTrade?.side && opts.aiTrade.side !== side) blocked = 'ai_direction_conflict';
      if (!blocked && opts.aiVeto?.veto) {
        if (opts.aiVeto.mode === 'active') blocked = 'ai_veto';
        else shadow = `ai_would_veto: ${opts.aiVeto.reason}`;
      }
      const quantitativeEvaluator = opts.aiMode === 'active' && aiArmed;
      const evaluation: SignalEvaluation = {
        evaluator: quantitativeEvaluator ? 'quantitative_m1' : 'range_breakout',
        aiMode: opts.aiMode ?? 'off',
        aiArmed,
        candle: { open: c.open, high: c.high, low: c.low, close: c.close },
        setup: {
          side,
          rangeHigh,
          rangeLow,
          breakoutBufferUsd: st.breakoutBufferUsd,
          breakoutLevel: side === 'long' ? rangeHigh + st.breakoutBufferUsd : rangeLow - st.breakoutBufferUsd,
          ema,
          emaConfirmed: side === 'long' ? c.close > ema : c.close < ema,
        },
        numeric: quantDecision ? {
          pattern: quantDecision.pattern,
          score: quantDecision.score,
          bodyRatio: quantDecision.bodyRatio,
          closeLocation: quantDecision.closeLocation,
          breakoutStrength: quantDecision.breakoutStrength,
          directionMatched: quantDecision.directionMatched,
          impulseAtr: quantDecision.impulseAtr,
          accepted: quantDecision.signalCode !== 0,
          reason: quantDecision.reason,
          thresholds: NUMERIC_THRESHOLDS,
        } : null,
        externalAi: opts.aiTrade || opts.aiVeto ? {
          decision: opts.aiTrade?.side ?? null,
          pattern: opts.aiTrade?.pattern ?? 'none',
          reason: opts.aiTrade?.reason ?? '',
          confidence: opts.aiTrade?.confidence ?? 0,
          veto: opts.aiVeto ? { active: opts.aiVeto.veto, reason: opts.aiVeto.reason } : null,
        } : null,
        controls: {
          entriesAllowed: opts.entriesAllowed,
          newsBlackout: !!opts.blackout,
          costR: r6(costR),
          maxCostR: f.maxCostR ?? 0,
          entriesToday: s.entriesToday,
          maxEntriesPerDay: Math.min(cfg.risk.maxEntriesPerDay, HARD_MAX_ENTRIES_PER_DAY),
          outcome: blocked ? 'suppressed' : 'entry_created',
          reason: blocked ?? (aiArmed ? 'numeric_candle_pattern' : side === 'long' ? 'range_break_up' : 'range_break_down'),
        },
      };
      if (blocked) {
        events.push({ ...base, evaluation, status: 'suppressed', reason: blocked, costR: r6(costR) });
      } else {
        const reason = aiArmed ? 'numeric_candle_pattern' : side === 'long' ? 'range_break_up' : 'range_break_down';
        events.push({ ...base, evaluation, status: 'acted', reason, costR: r6(costR), ...(shadow ? { shadow } : {}) });
        s.pending = { kind: 'entry', side, signalTs: c.ts, stopDist, targetDist: stopDist * st.rr, reason, atr, rangeHi: rangeHigh, rangeLo: rangeLow };
        events.push({ type: 'order', ts: c.ts, kind: 'entry', side, status: 'created', reason, signalTs: c.ts });
      }
    }
  } else if (inWindow && !s.signalDone && !ready && s.range.valid && !s.position) {
    // histórico insuficiente: não opera; registra uma vez por candle apenas como anomalia leve
    if (m === re) events.push({ type: 'risk', ts: c.ts, kind: 'insufficient_history', detail: { n: s.ind.n } });
  }

  // 8) patrimônio / drawdown
  const eq2 = markEquity(cfg, s, c.close);
  s.peakEquity = Math.max(s.peakEquity, eq2);
  const dd = s.peakEquity > 0 ? ((s.peakEquity - eq2) / s.peakEquity) * 100 : 0;
  s.maxDrawdownPct = Math.max(s.maxDrawdownPct, dd);
  const closedNow = events.some((e) => e.type === 'trade_close' || e.type === 'trade_open');
  if (closedNow || (c.ts / 60) % cfg.equityEvery === 0) {
    events.push({ type: 'equity', ts: c.ts, balance: s.balance, equity: r6(eq2), drawdownPct: r6(dd), exposurePct: r6(exposurePct(cfg, s, c.close, eq2)) });
  }

  s.lastTs = c.ts;
  s.lastClose = c.close;
  return { state: s, events };
}

/** Roda uma sequência de candles (backtest ou recuperação). cfgFor permite trocar de versão por data. */
export function runSteps(
  cfgFor: (ts: number) => EngineConfig,
  state: SimState,
  candles: Candle[],
  optsFor: (c: Candle) => StepOptions = () => ({ entriesAllowed: true }),
): StepOutput {
  let s = state;
  const events: EngineEvent[] = [];
  for (const c of candles) {
    const out = step(cfgFor(c.ts), s, c, optsFor(c));
    s = out.state;
    events.push(...out.events);
  }
  return { state: s, events };
}
