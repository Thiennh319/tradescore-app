import type { TradeDirection } from '../../constants/scoring';
import { useTradeStore } from '../../store/useTradeStore';
import { fetchKlines, fetchTickerPrice } from '../binanceApi';
import { AUTO_RULES, AUTO_TRADE_BTC, AUTO_TRADE_CONFIG as C, DAY_MS, HOUR_MS } from './config';
import { computeSnapshot, computeTrendSnapshot, isAgainstTrend, trendSide } from './strategy';
import type { AutoTrade, StrategySnapshot, TrendSnapshot } from './types';

export const TREND_STOP_REASON = 'Tự động: ngược xu hướng thị trường (EMA50/EMA200 khung 1H)';

export const TREND_4H_EXIT_REASON = 'Tự động: xu hướng khung 4 giờ đã đổi chiều (EMA50/EMA200)';

const FOUR_HOURS = 4 * HOUR_MS;
const cache = new Map<string, { candle: number; snapshot: StrategySnapshot }>();
const trendCache = new Map<string, { candle: number; snapshot: TrendSnapshot }>();

/** openTime của nến vừa đóng gần nhất, mặc định khung 1H. */
export function lastClosedCandle(now: number, candleMs: number = HOUR_MS): number {
  return Math.floor(now / candleMs) * candleMs - candleMs;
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

/** Chỉ báo 4H tại đúng nến `candle`; null nếu sàn chưa trả đủ nến 4H và nến ngày. */
export async function loadTrendSnapshot(
  symbol: string,
  candle: number,
): Promise<TrendSnapshot | null> {
  const hit = trendCache.get(symbol);
  if (hit?.candle === candle) return hit.snapshot;
  const [h4, daily] = await Promise.all([
    fetchKlines(symbol, '4h', C.klineLimit),
    fetchKlines(symbol, '1d', C.dailyKlineLimit),
  ]);
  if (h4.klines[h4.klines.length - 1]?.openTime !== candle) return null;
  if (daily.klines[daily.klines.length - 1]?.openTime !== lastClosedCandle(candle + FOUR_HOURS, DAY_MS)) return null;
  const snapshot = computeTrendSnapshot(h4.klines, daily.klines);
  if (snapshot) trendCache.set(symbol, { candle, snapshot });
  return snapshot;
}

export function clearSnapshotCache(): void {
  cache.clear();
  trendCache.clear();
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

/** Xu hướng đã ngược lệnh theo đúng khung của quy tắc tạo ra nó. */
export async function isTradeAgainstTrend(trade: AutoTrade, now: number): Promise<boolean> {
  if (AUTO_RULES[trade.ruleId].kind === 'PULLBACK') {
    return isOrderAgainstTrend(trade.symbol, trade.direction, now);
  }
  const snapshot = await loadTrendSnapshot(trade.symbol, lastClosedCandle(now, FOUR_HOURS));
  const side = snapshot ? trendSide(snapshot) : null;
  return side != null && side !== trade.direction;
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
