import type { TradeDirection } from '../../constants/scoring';
import type { Kline } from '../binanceApi';
import { AUTO_TRADE_CONFIG as C, AUTO_TRADE_ROUND_TRIP_COST, HOUR_MS } from './config';
import type {
  AutoTrade,
  AutoTradeExitReason,
  AutoTradeState,
  AutoTradeStats,
} from './types';

export function createAutoTradeState(startCapital: number, now: number): AutoTradeState {
  return {
    version: 1,
    strategyId: C.strategyId,
    mode: 'SIMULATION',
    startedAt: now,
    startCapital,
    trades: [],
    processed: {},
    missedHours: 0,
    lastRunAt: null,
    lastError: null,
  };
}

const sign = (d: TradeDirection) => (d === 'LONG' ? 1 : -1);

export function netPnlUsdt(trade: AutoTrade, price: number): number {
  const move = sign(trade.direction) * (price / trade.entryPrice - 1);
  return trade.marginUsdt * trade.leverage * (move - AUTO_TRADE_ROUND_TRIP_COST);
}

export function canOpen(trades: AutoTrade[], symbol: string, direction: TradeDirection): boolean {
  const open = trades.filter((t) => t.status === 'OPEN');
  if (open.some((t) => t.symbol === symbol)) return false;
  return open.filter((t) => t.direction === direction).length < C.maxSameDirection;
}

export function openTrade(input: {
  symbol: string;
  direction: TradeDirection;
  signalCandle: number;
  price: number;
  inputs: AutoTrade['inputs'];
  marginUsdt: number;
  leverage: number;
  now: number;
}): AutoTrade {
  const distance = C.trailAtr * input.inputs.coin.atr;
  return {
    id: `auto_${input.symbol}_${input.signalCandle}`,
    strategyId: C.strategyId,
    inputs: input.inputs,
    symbol: input.symbol,
    direction: input.direction,
    signalCandle: input.signalCandle,
    entryTime: input.now,
    entryPrice: input.price,
    stopLoss: input.price - sign(input.direction) * distance,
    trail: { distance, bestPrice: input.price },
    marginUsdt: input.marginUsdt,
    leverage: input.leverage,
    status: 'OPEN',
    checkedUntil: input.now,
    lastPrice: input.price,
  };
}

function closeTrade(
  trade: AutoTrade,
  exitPrice: number,
  exitTime: number,
  exitReason: AutoTradeExitReason,
): AutoTrade {
  const pnlUsdt = netPnlUsdt(trade, exitPrice);
  return {
    ...trade,
    status: pnlUsdt > 0 ? 'WIN' : 'LOSS',
    exitPrice,
    exitTime,
    exitReason,
    pnlUsdt,
    lastPrice: exitPrice,
    checkedUntil: exitTime,
  };
}

/**
 * Ghi giá tốt nhất của nến vừa kiểm tra; SL chỉ dời khi nến đó khép lại một giờ,
 * đúng như lúc backtest trên nến 1H.
 */
function trailStop(trade: AutoTrade, k: Kline): AutoTrade {
  if (!trade.trail) return trade;
  const long = trade.direction === 'LONG';
  const { distance } = trade.trail;
  const bestPrice = long
    ? Math.max(trade.trail.bestPrice, k.high)
    : Math.min(trade.trail.bestPrice, k.low);
  const next = { ...trade, trail: { distance, bestPrice } };
  if ((k.closeTime + 1) % HOUR_MS !== 0) return next;
  return {
    ...next,
    stopLoss: long
      ? Math.max(trade.stopLoss, bestPrice - distance)
      : Math.min(trade.stopLoss, bestPrice + distance),
  };
}

/** SL đã dời khỏi mức ban đầu, tức lệnh đóng vì giá quay đầu. */
export function isTrailedStop(trade: AutoTrade): boolean {
  if (!trade.trail) return false;
  const initial = trade.entryPrice - sign(trade.direction) * trade.trail.distance;
  return sign(trade.direction) * (trade.stopLoss - initial) > 0;
}

/**
 * Dò nến đã đóng theo thứ tự thời gian — nhờ vậy lệnh vẫn chốt đúng giá, đúng lúc
 * kể cả khi điện thoại tắt hoặc mất mạng giữa chừng.
 * Một nến chạm cả SL lẫn TP: tính là SL (thận trọng).
 */
export function applyCandles(trade: AutoTrade, candles: Kline[]): AutoTrade {
  if (trade.status !== 'OPEN') return trade;
  const long = trade.direction === 'LONG';
  const deadline = trade.entryTime + C.maxHoldMs;
  let next = trade;
  for (const k of candles) {
    // Nến chứa thời điểm vào lệnh có giá trước khi vào → bỏ, đã có kiểm tra giá hiện tại.
    if (k.openTime < trade.entryTime || k.closeTime <= next.checkedUntil) continue;
    if (k.openTime >= deadline) return closeTrade(next, k.open, deadline, 'TIME');
    if (long ? k.low <= next.stopLoss : k.high >= next.stopLoss) {
      const fill = long ? Math.min(k.open, next.stopLoss) : Math.max(k.open, next.stopLoss);
      return closeTrade(next, fill, k.closeTime, 'SL');
    }
    const tp = trade.takeProfit;
    if (tp != null && (long ? k.high >= tp : k.low <= tp)) {
      return closeTrade(next, tp, k.closeTime, 'TP');
    }
    next = { ...trailStop(next, k), checkedUntil: k.closeTime, lastPrice: k.close };
  }
  return next;
}

export function applyPrice(trade: AutoTrade, price: number, now: number): AutoTrade {
  if (trade.status !== 'OPEN') return trade;
  const long = trade.direction === 'LONG';
  if (long ? price <= trade.stopLoss : price >= trade.stopLoss) {
    // Giá đã vượt SL lúc kiểm tra: khớp ở giá xấu hơn, không tính đẹp ở đúng SL.
    return closeTrade(trade, price, now, 'SL');
  }
  const tp = trade.takeProfit;
  if (tp != null && (long ? price >= tp : price <= tp)) {
    return closeTrade(trade, tp, now, 'TP');
  }
  if (now >= trade.entryTime + C.maxHoldMs) return closeTrade(trade, price, now, 'TIME');
  return { ...trade, lastPrice: price };
}

/** Đóng ở giá hiện tại vì xu hướng đã ngược chiều lệnh. */
export function closeForTrend(trade: AutoTrade, price: number, now: number): AutoTrade {
  return trade.status === 'OPEN' ? closeTrade(trade, price, now, 'TREND') : trade;
}

export function computeAutoTradeStats(trades: AutoTrade[]): AutoTradeStats {
  const closed = trades
    .filter((t) => t.status !== 'OPEN')
    .sort((a, b) => (a.exitTime ?? 0) - (b.exitTime ?? 0));
  const pnls = closed.map((t) => t.pnlUsdt ?? 0);
  const wins = pnls.filter((p) => p > 0);
  const losses = pnls.filter((p) => p <= 0);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const p of pnls) {
    equity += p;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }
  return {
    closed: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRate: closed.length > 0 ? (wins.length / closed.length) * 100 : null,
    pnlUsdt: sum(pnls),
    avgWin: wins.length > 0 ? sum(wins) / wins.length : null,
    avgLoss: losses.length > 0 ? sum(losses) / losses.length : null,
    maxDrawdown,
  };
}
