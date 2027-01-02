import type { TradeDirection } from '../../constants/scoring';
import type { Kline } from '../binanceApi';
import { AUTO_TRADE_CONFIG as C, type PullbackRule, type TrendRule } from './config';
import type { StrategySnapshot, TrendSnapshot } from './types';

function ema(values: number[], alpha: number): number[] {
  const out: number[] = [];
  for (const v of values) {
    const prev = out.length > 0 ? out[out.length - 1]! : v;
    out.push(prev + alpha * (v - prev));
  }
  return out;
}

const last = (xs: number[]) => xs[xs.length - 1]!;

function trueRanges(klines: Kline[]): number[] {
  return klines.map((k, i) => {
    if (i === 0) return k.high - k.low;
    const prev = klines[i - 1]!.close;
    return Math.max(k.high - k.low, Math.abs(k.high - prev), Math.abs(k.low - prev));
  });
}

function move7d(closes: number[]): number {
  const week = closes.slice(-C.moveHours - 1);
  const path = week.slice(1).reduce((sum, c, i) => sum + Math.abs(c - week[i]!), 0);
  return path > 0 ? Math.abs(last(week) - week[0]!) / path : 0;
}

/** Chỉ báo tại nến 1H cuối cùng (nến đã đóng). */
export function computeSnapshot(klines: Kline[]): StrategySnapshot | null {
  if (klines.length < C.minCandles) return null;
  const closes = klines.map((k) => k.close);
  const gains = closes.slice(1).map((c, i) => Math.max(0, c - closes[i]!));
  const losses = closes.slice(1).map((c, i) => Math.max(0, closes[i]! - c));
  const gain = last(ema(gains, 1 / C.rsiPeriod));
  const loss = last(ema(losses, 1 / C.rsiPeriod));
  const rsi = loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
  return {
    close: last(closes),
    emaFast: last(ema(closes, 2 / (C.emaFast + 1))),
    emaSlow: last(ema(closes, 2 / (C.emaSlow + 1))),
    rsi,
    atr: last(ema(trueRanges(klines), 1 / C.atrPeriod)),
    move7d: move7d(closes),
  };
}

/** Chỉ báo khung 4H, cùng ATR của các ngày UTC đã khép. */
export function computeTrendSnapshot(klines4h: Kline[], daily: Kline[]): TrendSnapshot | null {
  if (klines4h.length < C.minCandles || daily.length < C.minDailyCandles) return null;
  const closes = klines4h.map((k) => k.close);
  return {
    close: last(closes),
    emaFast: last(ema(closes, 2 / (C.emaFast + 1))),
    emaSlow: last(ema(closes, 2 / (C.emaSlow + 1))),
    dailyAtr: last(ema(trueRanges(daily), 1 / C.dailyAtrPeriod)),
  };
}

export function trendSide(s: { emaFast: number; emaSlow: number }): TradeDirection | null {
  if (s.emaFast === s.emaSlow) return null;
  return s.emaFast > s.emaSlow ? 'LONG' : 'SHORT';
}

const isBeyondFast = (side: TradeDirection, s: TrendSnapshot): boolean =>
  side === 'LONG' ? s.close >= s.emaFast : s.close <= s.emaFast;

/** Chiều được vào theo quy tắc xu hướng 4H; null là đứng ngoài. */
export function trendEntry(rule: TrendRule, s: TrendSnapshot): TradeDirection | null {
  const side = trendSide(s);
  return side && (!rule.closeBeyondFast || isBeyondFast(side, s)) ? side : null;
}

/** Khoảng cách EMA50/EMA200 tính bằng ATR ngày: càng lớn thì xu hướng càng rõ. */
export const emaGapAtr = (s: TrendSnapshot): number => Math.abs(s.emaFast - s.emaSlow) / s.dailyAtr;

/** Xu hướng đã đủ rõ để nhồi thêm vào lệnh đầu đang có lãi. */
export function shouldAdd(
  rule: TrendRule,
  s: TrendSnapshot,
  first: { direction: TradeDirection; entryPrice: number },
): boolean {
  if (rule.addAtGap == null || trendEntry(rule, s) !== first.direction) return false;
  const inProfit = first.direction === 'LONG' ? s.close > first.entryPrice : s.close < first.entryPrice;
  return inProfit && emaGapAtr(s) >= rule.addAtGap;
}

/** Lệnh ngược xu hướng khi EMA50/EMA200 của chính đồng đó hoặc của BTC đi ngược chiều lệnh. */
export function isAgainstTrend(
  direction: TradeDirection,
  coin: StrategySnapshot,
  btc: StrategySnapshot,
): boolean {
  return [coin, btc].some((s) =>
    direction === 'LONG' ? s.emaFast < s.emaSlow : s.emaFast > s.emaSlow,
  );
}

/**
 * Thuận xu hướng, vào khi giá hồi:
 * LONG  — EMA50 > EMA200, giá trên EMA200, RSI14 < 35, BTC cũng EMA50 > EMA200.
 * SHORT — ngược lại (RSI14 > 65).
 * Quy tắc có `minBtcMove` thì BTC còn phải đi rõ hướng trong 7 ngày.
 */
export function resolveSignal(
  coin: StrategySnapshot,
  btc: StrategySnapshot,
  rule: PullbackRule,
): TradeDirection | null {
  if (rule.minBtcMove != null && btc.move7d <= rule.minBtcMove) return null;
  const btcUp = btc.emaFast > btc.emaSlow;
  if (
    btcUp &&
    coin.emaFast > coin.emaSlow &&
    coin.close > coin.emaSlow &&
    coin.rsi < C.rsiPullback
  ) {
    return 'LONG';
  }
  if (
    !btcUp &&
    coin.emaFast < coin.emaSlow &&
    coin.close < coin.emaSlow &&
    coin.rsi > 100 - C.rsiPullback
  ) {
    return 'SHORT';
  }
  return null;
}
