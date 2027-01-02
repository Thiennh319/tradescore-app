import { useAutoTradeStore } from '../../store/useAutoTradeStore';
import { allTrades, isBeyondStop } from './engine';
import { sign } from './exchange';
import type { AutoTrade } from './types';

/** Giá vừa chạm SL/TP chỉ được dùng trong chừng này; cũ hơn thì để lượt kiểm tra thường lo. */
const MAX_AGE_MS = 30_000;
/** Mất mạng hay trùng lượt chạy thì thử lại sau chừng này, không gọi dồn dập. */
const RETRY_MS = 10_000;

const crossed = new Map<string, { price: number; at: number }>();
let lastRunAt = 0;

const isCrossed = (trade: AutoTrade, price: number): boolean =>
  trade.status === 'OPEN' &&
  (isBeyondStop(trade, price) ||
    (trade.takeProfit != null && sign(trade.direction) * (price - trade.takeProfit) >= 0));

/** Giá khớp thật vừa chạm SL hoặc TP của lệnh đang mở, theo luồng giá trực tiếp. */
export function crossedPrices(now: number): Map<string, number> {
  for (const [symbol, { at }] of crossed) if (now - at > MAX_AGE_MS) crossed.delete(symbol);
  return new Map([...crossed].map(([symbol, { price }]) => [symbol, price]));
}

/** Nhận giá trực tiếp; có lệnh chạm SL hoặc TP thì gọi `run` ngay thay vì đợi lượt mỗi phút. */
export function watchStops(prices: Record<string, number>, now: number, run: () => Promise<void>): void {
  const open = allTrades(useAutoTradeStore.getState().state).filter((t) => t.status === 'OPEN');
  for (const trade of open) {
    const price = prices[trade.symbol];
    if (price != null && isCrossed(trade, price)) crossed.set(trade.symbol, { price, at: now });
  }
  const due = crossedPrices(now);
  const waiting = open.some((t) => due.has(t.symbol) && isCrossed(t, due.get(t.symbol)!));
  if (!waiting || now - lastRunAt < RETRY_MS) return;
  lastRunAt = now;
  void run().catch((e) => console.warn('[autoTrade] chạm SL/TP', e));
}

export function clearStopWatch(): void {
  crossed.clear();
  lastRunAt = 0;
}
