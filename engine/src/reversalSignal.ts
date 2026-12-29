// Regras do metodo de reversao seletiva. SOMENTE simulacao virtual: nenhuma ordem real.
import { CompactModel, predictProb } from './lgbm';

export interface ReversalPreset {
  strategy: string;          // valor gravado em trades.strategy
  dirModel: 'dir15' | 'dir60';
  holdMin: number;           // saida virtual apos N minutos
  confThreshold: number;     // |p_dir - 0.5| >= limiar
  volMin: number;            // p_vol >= volMin
  maxPositions: number | null; // null = sem limite do metodo (o modulo de risco do projeto limita a exposicao)
}
export const PRESETS: Record<string, ReversalPreset> = {
  // v1: validado, poucas operacoes (~0,3 a 0,8 por dia util). Uma posicao por vez.
  reversal_v1: { strategy: 'reversal_v1', dirModel: 'dir60', holdMin: 60, confThreshold: 0.1357, volMin: 0.60, maxPositions: 1 },
  // v2: "age em toda oportunidade" (~4,5 por dia util, fora da amostra 2020-2026). Sem limite de entradas/posicoes do metodo.
  reversal_v2: { strategy: 'reversal_v2', dirModel: 'dir15', holdMin: 15, confThreshold: 0.0944, volMin: 0.80, maxPositions: null },
};
export interface SignalDecision { signal: 'BUY' | 'SELL' | 'NONE'; pDir: number; pVol: number; reason: string }

export function decide(preset: ReversalPreset, models: { dir15: CompactModel; dir60: CompactModel; vol60: CompactModel },
                       features: Float64Array | null, openPositions: number): SignalDecision {
  if (!features) return { signal: 'NONE', pDir: NaN, pVol: NaN, reason: 'features_invalidas_ou_historico_insuficiente' };
  const pDir = predictProb(models[preset.dirModel], features), pVol = predictProb(models.vol60, features);
  if (preset.maxPositions !== null && openPositions >= preset.maxPositions) return { signal: 'NONE', pDir, pVol, reason: 'limite_de_posicoes' };
  if (pVol < preset.volMin) return { signal: 'NONE', pDir, pVol, reason: 'volatilidade_baixa' };
  if (pDir >= 0.5 + preset.confThreshold) return { signal: 'BUY', pDir, pVol, reason: 'confianca_alta_compra' };
  if (pDir <= 0.5 - preset.confThreshold) return { signal: 'SELL', pDir, pVol, reason: 'confianca_alta_venda' };
  return { signal: 'NONE', pDir, pVol, reason: 'confianca_insuficiente' };
}
