import type { TradeDirection } from '../../constants/scoring';
import type { Kline } from '../binanceApi';
import { AUTO_TRADE_CONFIG as C } from './config';
import type { StrategySnapshot } from './types';

function ema(values: number[], alpha: number): number[] {
  const out: number[] = [];
  for (const v of values) {
    const prev = out.length > 0 ? out[out.length - 1]! : v;
    out.push(prev + alpha * (v - prev));
  }
  return out;
}

/** Chỉ báo tại nến cuối cùng (nến đã đóng). */
export function computeSnapshot(klines: Kline[]): StrategySnapshot | null {
  if (klines.length < C.minCandles) return null;
  const closes = klines.map((k) => k.close);
  const gains = closes.slice(1).map((c, i) => Math.max(0, c - closes[i]!));
  const losses = closes.slice(1).map((c, i) => Math.max(0, closes[i]! - c));
  const ranges = klines.map((k, i) => {
    if (i === 0) return k.high - k.low;
    const prev = closes[i - 1]!;
    return Math.max(k.high - k.low, Math.abs(k.high - prev), Math.abs(k.low - prev));
  });
  const last = (xs: number[]) => xs[xs.length - 1]!;
  const gain = last(ema(gains, 1 / C.rsiPeriod));
  const loss = last(ema(losses, 1 / C.rsiPeriod));
  const rsi = loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
  return {
    close: last(closes),
    emaFast: last(ema(closes, 2 / (C.emaFast + 1))),
    emaSlow: last(ema(closes, 2 / (C.emaSlow + 1))),
    rsi,
    atr: last(ema(ranges, 1 / C.atrPeriod)),
  };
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
 */
export function resolveSignal(
  coin: StrategySnapshot,
  btc: StrategySnapshot,
): TradeDirection | null {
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
