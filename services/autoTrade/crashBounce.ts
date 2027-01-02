import type { Kline } from '../binanceApi';
import type { CrashBounceRule } from './config';
import type { BounceSnapshot } from './types';

/** Mức tăng/giảm của đồng so với BTC tới từng nến; null khi thiếu nến để so. */
function movesAgainstBtc(coin: Kline[], btc: Kline[], { windowCandles, candleMs }: CrashBounceRule) {
  const btcClose = new Map(btc.map((k) => [k.openTime, k.close]));
  const back = windowCandles - 1;
  return coin.map((k, i) => {
    const from = coin[i - back];
    if (!from || k.openTime - from.openTime !== back * candleMs) return null;
    const [now, before] = [btcClose.get(k.openTime), btcClose.get(from.openTime)];
    return now && before ? k.close / from.close - now / before : null;
  });
}

/**
 * Lúc đông nhất có bao nhiêu đồng cùng giảm hơn BTC `minDrop`, xét trong nến cuối
 * và `waitCandles` nến trước đó (khoảng một giờ).
 */
export function countFallingTogether(coins: Kline[][], btc: Kline[], rule: CrashBounceRule): number {
  const falling = new Map<number, number>();
  const last = btc[btc.length - 1]?.openTime ?? 0;
  for (const coin of coins) {
    movesAgainstBtc(coin, btc, rule).forEach((move, i) => {
      const { openTime } = coin[i]!;
      if (move == null || move > -rule.minDrop || openTime < last - rule.waitCandles * rule.candleMs) return;
      falling.set(openTime, (falling.get(openTime) ?? 0) + 1);
    });
  }
  return Math.max(0, ...falling.values());
}

/**
 * Bắt đáy tại nến cuối cùng của `coin` (đã đóng):
 * đồng vừa rơi mạnh hơn BTC ít nhất `minDrop` trong `windowCandles` nến, và đây là nến đầu tiên
 * kể từ đó đóng cửa trên đỉnh nến liền trước. Null là chưa có tín hiệu.
 */
export function findBounce(coin: Kline[], btc: Kline[], rule: CrashBounceRule): BounceSnapshot | null {
  const moves = movesAgainstBtc(coin, btc, rule);
  const end = coin.length - 1;
  let trigger = -1;
  let lastShock = -Infinity;
  moves.forEach((move, i) => {
    if (move == null || Math.abs(move) < rule.minDrop) return;
    if (i - lastShock > rule.quietCandles && move < 0) trigger = i;
    lastShock = i;
  });
  if (trigger < rule.windowCandles || end - trigger > rule.waitCandles) return null;

  const turned = (i: number) => coin[i]!.close > coin[i - 1]!.high;
  if (!turned(end)) return null;
  for (let i = trigger; i < end; i++) if (turned(i)) return null;

  const start = trigger - rule.windowCandles + 1;
  return {
    close: coin[end]!.close,
    triggerCandle: coin[trigger]!.openTime,
    drop: moves[trigger]!,
    top: Math.max(...coin.slice(start, trigger + 1).map((k) => k.high)),
    bottom: Math.min(...coin.slice(start).map((k) => k.low)),
  };
}

/** SL dưới đáy, TP hồi lại một phần cú giảm; tính một lần lúc vào lệnh. */
export function bounceLevels(
  { top, bottom }: BounceSnapshot,
  entry: number,
  rule: CrashBounceRule,
): { stopLoss: number; takeProfit: number } {
  const fall = top - bottom;
  return {
    stopLoss: Math.min(bottom - rule.stopBelowBottom * fall, entry * (1 - rule.minStop)),
    takeProfit: entry + rule.takeProfitOfFall * fall,
  };
}
