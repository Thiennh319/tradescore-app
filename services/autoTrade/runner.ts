import { Platform } from 'react-native';
import { CAPITAL_RATIOS } from '../../constants/capitalManagement';
import type { Timeframe } from '../../constants/scoring';
import { useTradeStore } from '../../store/useTradeStore';
import { useAutoTradeStore } from '../../store/useAutoTradeStore';
import { fetchKlines, fetchTickerPrice, isBinanceTrafficBlocked } from '../binanceApi';
import { presentLocalNotification, PRICE_ALERT_CHANNEL_ID } from '../localNotification';
import {
  AUTO_TRADE_BTC,
  AUTO_TRADE_CONFIG as C,
  AUTO_TRADE_SYMBOLS,
  HOUR_MS,
} from './config';
import {
  applyCandles,
  applyPrice,
  canOpen,
  closeForTrend,
  createAutoTradeState,
  openTrade,
} from './engine';
import { applyManualStops, syncTradesToJournal } from './journalBridge';
import { resolveSignal } from './strategy';
import {
  isOrderAgainstTrend,
  lastClosedCandle,
  loadSnapshot,
  stopJournalOrdersAgainstTrend,
} from './trendStop';
import type { AutoTrade, AutoTradeState } from './types';

export interface AutoTradeRunSettings {
  accountSize: number;
  leverage: number;
}

const FIVE_MIN = 5 * 60_000;
const MAX_CANDLES = 1500;
const MIN_RUN_GAP_MS = 45_000;

/** Khung nến nhỏ nhất còn phủ hết khoảng thời gian app không chạy. */
export function catchUpRequest(gapMs: number): { timeframe: Timeframe; limit: number } {
  const need5m = Math.ceil(gapMs / FIVE_MIN) + 2;
  if (need5m <= MAX_CANDLES) return { timeframe: '5m', limit: need5m };
  return { timeframe: '1h', limit: Math.min(MAX_CANDLES, Math.ceil(gapMs / HOUR_MS) + 2) };
}

async function updateOpenTrade(trade: AutoTrade, now: number): Promise<AutoTrade> {
  let next = trade;
  const gap = now - trade.checkedUntil;
  if (gap >= FIVE_MIN) {
    const { timeframe, limit } = catchUpRequest(gap);
    const res = await fetchKlines(trade.symbol, timeframe, limit);
    // Dữ liệu cache không chứng minh được khoảng thời gian vừa qua → chờ lượt sau.
    if (res.fromCache) return trade;
    next = applyCandles(trade, res.klines);
    if (next.status !== 'OPEN') return next;
  }
  const ticker = await fetchTickerPrice(trade.symbol);
  if (ticker.fromCache) return next;
  next = applyPrice(next, ticker.price, now);
  if (next.status !== 'OPEN') return next;
  return (await isOrderAgainstTrend(trade.symbol, trade.direction, now))
    ? closeForTrend(next, ticker.price, now)
    : next;
}

async function notifyTrade(trade: AutoTrade): Promise<void> {
  const coin = trade.symbol.replace('USDT', '');
  const opened = trade.status === 'OPEN';
  await presentLocalNotification({
    title: opened
      ? `[Mô phỏng] Đã vào ${trade.direction} ${coin}`
      : `[Mô phỏng] Đã đóng ${coin}: ${trade.status === 'WIN' ? 'thắng' : 'thua'}`,
    body: opened
      ? `Giá vào ${trade.entryPrice} · SL chạy theo giá, bắt đầu ở ${trade.stopLoss.toPrecision(6)}`
      : `Lãi/lỗ sau phí: ${(trade.pnlUsdt ?? 0).toFixed(2)} USDT`,
    channelId: PRICE_ALERT_CHANNEL_ID,
    data: { type: 'auto-trade', id: trade.id },
  }).catch(() => false);
}

/** Một nhịp thuần logic: chốt lệnh đang mở trước, rồi mới xét tín hiệu mới. */
export async function stepAutoTrade(
  prev: AutoTradeState,
  settings: AutoTradeRunSettings,
  now: number,
): Promise<{ state: AutoTradeState; changed: AutoTrade[] }> {
  const errors: string[] = [];
  const changed: AutoTrade[] = [];
  const fail = (symbol: string, e: unknown) =>
    errors.push(`${symbol}: ${e instanceof Error ? e.message : String(e)}`);

  let trades: AutoTrade[] = [];
  for (const trade of prev.trades) {
    if (trade.status !== 'OPEN') {
      trades.push(trade);
      continue;
    }
    try {
      const updated = await updateOpenTrade(trade, now);
      if (updated.status !== 'OPEN') changed.push(updated);
      trades.push(updated);
    } catch (e) {
      fail(trade.symbol, e);
      trades.push(trade);
    }
  }

  // Lệnh vừa đóng ở trên đã đổi vốn, nên cỡ lệnh mới tính theo vốn sau khi cập nhật.
  const equity = changed.reduce((sum, t) => sum + (t.pnlUsdt ?? 0), settings.accountSize);
  const marginUsdt = Math.max(0, equity) * CAPITAL_RATIOS.sizePercent;
  const processed = { ...prev.processed };
  let missedHours = prev.missedHours;
  const hourStart = Math.floor(now / HOUR_MS) * HOUR_MS;
  const candle = lastClosedCandle(now);
  const inWindow = now - hourStart <= C.entryWindowMs;
  const todo = AUTO_TRADE_SYMBOLS.filter((s) => (processed[s] ?? 0) < candle);

  if (inWindow && todo.length > 0) {
    try {
      const btc = await loadSnapshot(AUTO_TRADE_BTC, candle);
      for (const symbol of btc ? todo : []) {
        try {
          const coin = symbol === AUTO_TRADE_BTC ? btc : await loadSnapshot(symbol, candle);
          if (!coin || !btc) continue;
          const direction = resolveSignal(coin, btc);
          if (direction && marginUsdt > 0 && canOpen(trades, symbol, direction)) {
            const ticker = await fetchTickerPrice(symbol);
            if (ticker.fromCache) continue;
            const trade = openTrade({
              symbol,
              direction,
              signalCandle: candle,
              price: ticker.price,
              inputs: { coin, btc },
              marginUsdt,
              leverage: settings.leverage,
              now,
            });
            trades = [...trades, trade];
            changed.push(trade);
          }
          const last = processed[symbol];
          if (symbol === AUTO_TRADE_BTC && last != null) {
            missedHours += Math.max(0, Math.round((candle - last) / HOUR_MS) - 1);
          }
          processed[symbol] = candle;
        } catch (e) {
          fail(symbol, e);
        }
      }
    } catch (e) {
      fail(AUTO_TRADE_BTC, e);
    }
  }

  return {
    state: {
      ...prev,
      strategyId: C.strategyId,
      trades,
      processed,
      missedHours,
      lastRunAt: now,
      lastError: errors.length > 0 ? errors.join(' · ') : null,
    },
    changed,
  };
}

let running = false;

/** Gọi mỗi phút trên điện thoại. Web không bao giờ chạy — chỉ xem bản đồng bộ. */
export async function runAutoTrade(): Promise<void> {
  if (Platform.OS === 'web' || running || isBinanceTrafficBlocked()) return;
  running = true;
  try {
    const store = useAutoTradeStore.getState();
    await store.hydrate();
    const now = Date.now();
    const saved = useAutoTradeStore.getState().state;
    // Dịch vụ nền và màn hình đang mở cùng gọi mỗi phút.
    if (saved?.lastRunAt != null && Math.abs(now - saved.lastRunAt) < MIN_RUN_GAP_MS) return;
    if (!useTradeStore.getState().hydrated) await useTradeStore.getState().hydrate();
    // Trước khi đọc vốn: đóng lệnh ở đây làm thay đổi vốn.
    await stopJournalOrdersAgainstTrend(now);
    const { settings, aiTradeJournal } = useTradeStore.getState();
    const loaded = saved ?? createAutoTradeState(settings.accountSize, now);
    const before = { ...loaded, trades: applyManualStops(loaded.trades, aiTradeJournal) };
    const { state, changed } = await stepAutoTrade(before, settings, now);
    await store.save(state);
    // Lưu trước rồi mới ghi nhật ký: nếu app bị tắt giữa chừng, lượt sau ghi bù phần thiếu.
    await syncTradesToJournal(state.trades);
    for (const trade of changed) await notifyTrade(trade);
    const { syncOnAction } = await import('../driveSyncService');
    await syncOnAction('AUTO_TRADE_UPDATED');
  } finally {
    running = false;
  }
}
