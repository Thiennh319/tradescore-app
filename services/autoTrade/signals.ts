import type { TradeDirection } from '../../constants/scoring';
import { AUTO_TRADE_BTC, type AutoRule } from './config';
import { resolveSignal, trendEntry } from './strategy';
import { loadBounce, loadSnapshot, loadTrendSnapshot } from './trendStop';
import type { AutoTradeInputs } from './types';

export type RuleSignal =
  | { direction: TradeDirection; inputs: AutoTradeInputs }
  | { direction: null; inputs: AutoTradeInputs | null };

/** Tín hiệu của quy tắc tại đúng nến `candle`; null nếu sàn chưa trả nến đó. */
export async function loadRuleSignal(
  rule: AutoRule,
  symbol: string,
  candle: number,
): Promise<RuleSignal | null> {
  // Xét cả danh sách mỗi tuần một lần, không theo từng đồng: xem takerFlow.ts.
  if (rule.kind === 'TAKER_FLOW') return null;
  if (rule.kind === 'CRASH_BOUNCE') {
    const bounce = await loadBounce(rule, symbol, candle);
    if (bounce === undefined) return null;
    return bounce ? { direction: 'LONG', inputs: { bounce } } : { direction: null, inputs: null };
  }
  if (rule.kind === 'TREND_4H') {
    const trend = await loadTrendSnapshot(symbol, candle);
    return trend && { direction: trendEntry(rule, trend), inputs: { trend } };
  }
  const btc = await loadSnapshot(AUTO_TRADE_BTC, candle);
  const coin = symbol === AUTO_TRADE_BTC ? btc : await loadSnapshot(symbol, candle);
  return btc && coin && { direction: resolveSignal(coin, btc, rule), inputs: { coin, btc } };
}
