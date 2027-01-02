import type { TradeDirection } from '../../constants/scoring';
import { useTradeStore } from '../../store/useTradeStore';
import { fetchKlines, fetchTickerPrice, type Kline } from '../binanceApi';
import { AUTO_RULES, AUTO_TRADE_BTC, AUTO_TRADE_CONFIG as C, DAY_MS, HOUR_MS, type CrashBounceRule } from './config';
import { countFallingTogether, findBounce } from './crashBounce';
import { computeSnapshot, computeTrendSnapshot, isAgainstTrend, trendSide } from './strategy';
import type { AutoTrade, BounceSnapshot, StrategySnapshot, TrendSnapshot } from './types';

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

/** Đủ nến để biết cú giảm là mới: 12 nến chờ đảo chiều + 48 nến yên trước đó + 5 nến đo. */
const BOUNCE_KLINES = 90;

const candleCache = new Map<string, { candle: number; klines: Promise<Kline[] | null> }>();

/** Nến 5 phút kết thúc đúng ở `candle`; null nếu sàn chưa trả nến đó. */
function loadCandles(symbol: string, candle: number): Promise<Kline[] | null> {
  const hit = candleCache.get(symbol);
  if (hit?.candle === candle) return hit.klines;
  const klines = fetchKlines(symbol, '5m', BOUNCE_KLINES).then((res) =>
    res.klines[res.klines.length - 1]?.openTime === candle ? res.klines : null,
  );
  candleCache.set(symbol, { candle, klines });
  // Thiếu nến hoặc mất mạng thì lượt sau tải lại.
  const forget = () => candleCache.delete(symbol);
  klines.then((loaded) => loaded ?? forget(), forget);
  return klines;
}

/** Undefined nếu sàn chưa trả đủ nến; null là chưa có tín hiệu. */
export async function loadBounce(
  rule: CrashBounceRule,
  symbol: string,
  candle: number,
): Promise<BounceSnapshot | null | undefined> {
  const [coin, btc] = await Promise.all([
    loadCandles(symbol, candle),
    loadCandles(AUTO_TRADE_BTC, candle),
  ]);
  if (!coin || !btc) return undefined;
  const bounce = findBounce(coin, btc, rule);
  if (!bounce || rule.minFalling <= 1) return bounce;
  const loaded = await Promise.allSettled(rule.symbols.map((s) => loadCandles(s, candle)));
  const coins = loaded.flatMap((r) => (r.status === 'fulfilled' && r.value ? [r.value] : []));
  if (countFallingTogether(coins, btc, rule) >= rule.minFalling) return bounce;
  // Thiếu nến của đồng khác thì chưa kết luận được là rơi một mình.
  return coins.length === rule.symbols.length ? null : undefined;
}

export function clearSnapshotCache(): void {
  cache.clear();
  trendCache.clear();
  candleCache.clear();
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
  const { kind } = AUTO_RULES[trade.ruleId];
  // Bắt đáy vốn là đi ngược xu hướng: chỉ thoát theo TP, SL và thời gian. Mua chủ động thoát khi đổi danh sách tuần.
  if (kind === 'CRASH_BOUNCE' || kind === 'TAKER_FLOW') return false;
  if (kind === 'PULLBACK') {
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
