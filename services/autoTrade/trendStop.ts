import type { TradeDirection } from '../../constants/scoring';
import { useTradeStore } from '../../store/useTradeStore';
import { fetchKlines, fetchTickerPrice } from '../binanceApi';
import { AUTO_TRADE_BTC, AUTO_TRADE_CONFIG as C, HOUR_MS } from './config';
import { computeSnapshot, isAgainstTrend } from './strategy';
import type { StrategySnapshot } from './types';

export const TREND_STOP_REASON = 'Tự động: ngược xu hướng thị trường (EMA50/EMA200 khung 1H)';

const cache = new Map<string, { candle: number; snapshot: StrategySnapshot }>();

/** openTime của nến 1H vừa đóng gần nhất. */
export function lastClosedCandle(now: number): number {
  return Math.floor(now / HOUR_MS) * HOUR_MS - HOUR_MS;
}

/** Chỉ báo tại đúng nến `candle`; null nếu sàn chưa trả nến đó (không dùng số liệu cũ). */
export async function loadSnapshot(
  symbol: string,
  candle: number,
): Promise<StrategySnapshot | null> {
  const hit = cache.get(symbol);
  if (hit?.candle === candle) return hit.snapshot;
  const res = await fetchKlines(symbol, '1h', C.klineLimit);
  if (res.klines[res.klines.length - 1]?.openTime !== candle) return null;
  const snapshot = computeSnapshot(res.klines);
  if (snapshot) cache.set(symbol, { candle, snapshot });
  return snapshot;
}

export function clearSnapshotCache(): void {
  cache.clear();
}

/** Thiếu dữ liệu thì coi như chưa ngược: không dừng lệnh khi chưa chắc. */
export async function isOrderAgainstTrend(
  symbol: string,
  direction: TradeDirection,
  now: number,
): Promise<boolean> {
  const candle = lastClosedCandle(now);
  const btc = await loadSnapshot(AUTO_TRADE_BTC, candle);
  const coin = symbol === AUTO_TRADE_BTC ? btc : await loadSnapshot(symbol, candle);
  return coin != null && btc != null && isAgainstTrend(direction, coin, btc);
}

/** Hủy lệnh chờ và đóng lệnh đang chạy (không phải AUTO) khi ngược xu hướng. */
export async function stopJournalOrdersAgainstTrend(now: number): Promise<void> {
  const store = useTradeStore.getState();
  const orders = store.aiTradeJournal.filter(
    (e) =>
      !e.archived &&
      e.strategySource !== 'AUTO' &&
      (e.outcome.status === 'PENDING' || e.outcome.status === 'OPEN'),
  );
  for (const order of orders) {
    try {
      if (!(await isOrderAgainstTrend(order.symbol, order.scoring.direction, now))) continue;
      if (order.outcome.status === 'PENDING') {
        await store.cancelPendingOrder(order.id, {
          exitReason: 'PLAN_HEALTH_CANCEL',
          notes: TREND_STOP_REASON,
        });
        continue;
      }
      const ticker = await fetchTickerPrice(order.symbol);
      if (ticker.fromCache) continue;
      await store.closeTradeEntry(order.id, {
        exitPrice: ticker.price,
        exitTimestamp: now,
        exitReason: 'MANUAL_CLOSE',
        closeReason: TREND_STOP_REASON,
      });
    } catch (e) {
      // Mất mạng hoặc lỗi một đồng: lượt sau (một phút) thử lại, không chặn các lệnh khác.
      console.warn('[autoTrade] trend stop', order.symbol, e);
    }
  }
}
