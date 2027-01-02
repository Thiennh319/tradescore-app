import type { TradeDirection } from '../../constants/scoring';
import type { Kline } from '../binanceApi';
import {
  AUTO_RULES,
  AUTO_WALLET_IDS,
  AUTO_TRADE_CONFIG as C,
  autoTradeId,
  HOUR_MS,
  type AutoRule,
  type AutoRuleId,
  type AutoWalletId,
} from './config';
import { bounceLevels } from './crashBounce';
import {
  computeTradeCosts,
  liquidationCosts,
  liquidationPrice,
  quantityOf,
  roundPrice,
  sign,
  slippedExit,
  TAKER_FEE_RATE,
} from './exchange';
import type {
  FundingEvent,
  AutoTrade,
  AutoTradeExitReason,
  AutoTradeInputs,
  AutoTradeState,
  AutoTradeStats,
  AutoWallet,
} from './types';

export function createWallet(startCapital: number = C.startCapital): AutoWallet {
  return { startCapital, trades: [], processed: {}, blocked: {} };
}

export function createAutoTradeState(now: number): AutoTradeState {
  return {
    version: 2,
    mode: 'SIMULATION',
    startedAt: now,
    wallets: { 1: createWallet(), 2: createWallet(), 3: createWallet(), 4: createWallet(), 5: createWallet(), 6: createWallet(), 7: createWallet(), 8: createWallet() },
    missedHours: 0,
    lastRunAt: null,
    lastError: null,
  };
}

/** Khóa của một đồng trong một quy tắc: ví chung có thể giữ cùng đồng ở cả hai quy tắc. */
export const slotKey = (ruleId: AutoRuleId, symbol: string): string => `${ruleId}:${symbol}`;

export function allTrades(state: AutoTradeState | null): AutoTrade[] {
  return state ? AUTO_WALLET_IDS.flatMap((id) => state.wallets[id].trades) : [];
}

/** Vốn đã chốt; lệnh đang mở chưa tính vào, đúng như số dư ví của Binance. */
export function walletCapital(wallet: AutoWallet): number {
  return wallet.trades.reduce(
    (sum, t) => (t.status === 'OPEN' ? sum : sum + (t.pnlUsdt ?? 0)),
    wallet.startCapital,
  );
}

/** Vốn còn trống sau ký quỹ, phí vào và funding của các lệnh đang mở. */
export function freeCapital(wallet: AutoWallet): number {
  return wallet.trades.reduce((sum, t) => {
    if (t.status !== 'OPEN') return sum;
    const funding = (t.funding ?? []).reduce((total, f) => total + f.amount, 0);
    return sum - t.marginUsdt * (1 + t.leverage * TAKER_FEE_RATE) + funding;
  }, walletCapital(wallet));
}

/** Các lệnh đang mở nằm chung một vị thế trên sàn: cùng đồng, cùng chiều. */
export const positionLegs = (
  trades: AutoTrade[],
  { symbol, direction }: Pick<AutoTrade, 'symbol' | 'direction'>,
): AutoTrade[] =>
  trades.filter((t) => t.status === 'OPEN' && t.symbol === symbol && t.direction === direction);

/**
 * Thêm lệnh mới vào ví. Binance gộp lệnh cùng đồng, cùng chiều thành một vị thế
 * với giá vào trung bình; mỗi lệnh vẫn giữ SL và quy tắc thoát riêng.
 */
export function addTrade(trades: AutoTrade[], trade: AutoTrade): AutoTrade[] {
  const legs = positionLegs(trades, trade);
  if (legs.length === 0) return [...trades, trade];
  const all = [...legs, trade];
  const quantity = all.reduce((sum, t) => sum + quantityOf(t), 0);
  const value = all.reduce((sum, t) => sum + quantityOf(t) * (t.positionEntry ?? t.entryPrice), 0);
  const positionEntry = value / quantity;
  return [...trades.map((t) => (legs.includes(t) ? { ...t, positionEntry } : t)), { ...trade, positionEntry }];
}

/** Giá trị một lệnh mới theo tỷ lệ vốn, không vượt phần vốn còn trống. */
export function orderNotional(wallet: AutoWallet, marginRatio: number, leverage: number): number {
  const margin = Math.min(
    walletCapital(wallet) * marginRatio,
    freeCapital(wallet) / (1 + leverage * TAKER_FEE_RATE),
  );
  return Math.max(0, margin) * leverage;
}

/**
 * Quy tắc xu hướng 4H: lệnh bị dừng trước khi xu hướng đổi thì đồng đó nghỉ
 * tới lần đổi chiều kế tiếp, không vào lại ngay ở nến sau.
 * Riêng lệnh dừng ở SL hòa vốn thì được vào lại khi nến 4 giờ kế tiếp đóng.
 * Lệnh nhồi bị dừng thì không khóa đồng đó: chỉ lệnh đầu quyết định.
 */
export function blockStopped(wallet: AutoWallet, closed: AutoTrade[]): AutoWallet {
  const stopped = closed.filter(
    (t) =>
      AUTO_RULES[t.ruleId].kind === 'TREND_4H' &&
      !t.addedTo &&
      t.exitReason !== 'TREND' &&
      !(t.exitReason === 'SL' && isBreakEvenStop(t)),
  );
  if (stopped.length === 0) return wallet;
  const blocks = stopped.map((t) => [slotKey(t.ruleId, t.symbol), t.direction]);
  return { ...wallet, blocked: { ...wallet.blocked, ...Object.fromEntries(blocks) } };
}

/** Mỗi quy tắc: một lệnh mỗi đồng, tối đa ba lệnh mỗi chiều; quy tắc bắt đáy tối đa năm lệnh. */
export function canOpen(
  trades: AutoTrade[],
  ruleId: AutoRuleId,
  symbol: string,
  direction: TradeDirection,
): boolean {
  const open = trades.filter((t) => t.status === 'OPEN' && t.ruleId === ruleId);
  if (open.some((t) => t.symbol === symbol)) return false;
  const rule = AUTO_RULES[ruleId];
  if (rule.kind === 'CRASH_BOUNCE') return open.length < rule.maxOpen;
  const sameDirection = open.filter((t) => t.direction === direction && !t.addedTo).length;
  return sameDirection < (rule.kind === 'TAKER_FLOW' ? rule.perSide : C.maxSameDirection);
}

/** Lệnh đầu còn mở và chưa được nhồi lần nào. */
export function tradeToAdd(trades: AutoTrade[], ruleId: AutoRuleId, symbol: string): AutoTrade | undefined {
  return trades.find(
    (t) =>
      t.status === 'OPEN' &&
      t.ruleId === ruleId &&
      t.symbol === symbol &&
      !t.addedTo &&
      !trades.some((other) => other.addedTo === t.id),
  );
}

/** Cú rơi này xảy ra khi đồng đó còn đang có lệnh: không dùng để mua tiếp. */
export function isBounceUsed(trades: AutoTrade[], ruleId: AutoRuleId, symbol: string, inputs: AutoTradeInputs): boolean {
  if (!('bounce' in inputs)) return false;
  const { triggerCandle } = inputs.bounce;
  return trades.some(
    (t) => t.ruleId === ruleId && t.symbol === symbol && (t.exitTime ?? Infinity) >= triggerCandle,
  );
}

/** Giá đóng của nến tạo tín hiệu. */
export function signalClose(inputs: AutoTradeInputs): number {
  if ('coin' in inputs) return inputs.coin.close;
  if ('flow' in inputs) return inputs.flow.close;
  return 'trend' in inputs ? inputs.trend.close : inputs.bounce.close;
}

/** SL và cách thoát lệnh, tính một lần lúc vào. */
function exitPlan(
  rule: AutoRule,
  inputs: AutoTradeInputs,
  direction: TradeDirection,
  price: number,
  tickSize: number,
  leverage: number,
): Pick<AutoTrade, 'stopLoss' | 'takeProfit' | 'trail' | 'maxHoldMs'> {
  const stopFrom = (distance: number) => roundPrice(price - sign(direction) * distance, tickSize);
  if (rule.kind === 'PULLBACK' && 'coin' in inputs) {
    const distance = rule.trailAtr * inputs.coin.atr;
    return { stopLoss: stopFrom(distance), trail: { distance, bestPrice: price }, maxHoldMs: rule.maxHoldMs };
  }
  if (rule.kind === 'TREND_4H' && 'trend' in inputs) {
    return { stopLoss: stopFrom(rule.stopDailyAtr * inputs.trend.dailyAtr) };
  }
  if (rule.kind === 'CRASH_BOUNCE' && 'bounce' in inputs) {
    const { stopLoss, takeProfit } = bounceLevels(inputs.bounce, price, rule);
    return {
      stopLoss: roundPrice(stopLoss, tickSize),
      takeProfit: roundPrice(takeProfit, tickSize),
      maxHoldMs: rule.maxHoldMs,
    };
  }
  // Không đặt SL: mốc này nằm sau giá thanh lý, tức là mất hết ký quỹ của lệnh.
  if (rule.kind === 'TAKER_FLOW') return { stopLoss: stopFrom(price / leverage) };
  throw new Error(`Số liệu không khớp quy tắc ${rule.id}`);
}

export function openTrade(input: {
  walletId: AutoWalletId;
  rule: AutoRule;
  symbol: string;
  direction: TradeDirection;
  signalCandle: number;
  price: number;
  inputs: AutoTrade['inputs'];
  marginUsdt: number;
  leverage: number;
  tickSize: number;
  addedTo?: string;
  now: number;
}): AutoTrade {
  const { rule, inputs } = input;
  return {
    id: autoTradeId(input.walletId, rule.id, input.symbol, input.signalCandle),
    walletId: input.walletId,
    ruleId: rule.id,
    strategyId: rule.strategyId,
    inputs,
    symbol: input.symbol,
    direction: input.direction,
    ...(input.addedTo ? { addedTo: input.addedTo } : {}),
    signalCandle: input.signalCandle,
    entryTime: input.now,
    entryPrice: input.price,
    ...exitPlan(rule, inputs, input.direction, input.price, input.tickSize, input.leverage),
    tickSize: input.tickSize,
    marginUsdt: input.marginUsdt,
    leverage: input.leverage,
    status: 'OPEN',
    checkedUntil: input.now,
    lastPrice: input.price,
  };
}

function mergeFunding(events: FundingEvent[] | undefined): FundingEvent[] | undefined {
  if (!events || events.length < 2) return events;
  const sum = (pick: (f: FundingEvent) => number) => events.reduce((total, f) => total + pick(f), 0);
  return [{ time: events[events.length - 1]!.time, rate: sum((f) => f.rate), amount: sum((f) => f.amount) }];
}

function closeTrade(
  trade: AutoTrade,
  exitPrice: number,
  exitTime: number,
  exitReason: AutoTradeExitReason,
): AutoTrade {
  // Lệnh đóng trước kỳ funding nào thì không trả hay nhận kỳ đó.
  const funding = trade.funding?.filter((f) => f.time <= exitTime);
  // Ví đổi danh sách mỗi tuần có rất nhiều lệnh: gộp các kỳ funding để dữ liệu đồng bộ không phình to.
  const merged = AUTO_RULES[trade.ruleId].kind === 'TAKER_FLOW' ? mergeFunding(funding) : funding;
  const held = { ...trade, funding: merged };
  const costs = exitReason === 'LIQ' ? liquidationCosts(held) : computeTradeCosts(held, exitPrice);
  const pnlUsdt = costs.net;
  return {
    ...held,
    status: pnlUsdt > 0 ? 'WIN' : 'LOSS',
    exitPrice,
    exitTime,
    exitReason,
    feeUsdt: costs.entryFee + costs.exitFee,
    pnlUsdt,
    lastPrice: exitPrice,
    checkedUntil: exitTime,
  };
}

const deadlineOf = (trade: AutoTrade): number =>
  trade.maxHoldMs == null ? Infinity : trade.entryTime + trade.maxHoldMs;

const stopAt = (trade: AutoTrade, price: number): number =>
  trade.tickSize ? roundPrice(price, trade.tickSize) : price;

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
      ? Math.max(trade.stopLoss, stopAt(trade, bestPrice - distance))
      : Math.min(trade.stopLoss, stopAt(trade, bestPrice + distance)),
  };
}

/**
 * Quy tắc xu hướng 4H: nến vừa đóng đã đi đúng hướng đủ xa thì dời SL về hòa vốn, rồi để yên.
 * Tính từ số liệu lưu sẵn trong lệnh, nên lệnh mở trước khi có quy tắc này cũng áp dụng được.
 */
function moveToBreakEven(trade: AutoTrade, k: Kline): AutoTrade {
  const rule = AUTO_RULES[trade.ruleId];
  if (rule.kind !== 'TREND_4H' || !('trend' in trade.inputs) || isBreakEvenStop(trade)) return trade;
  const side = sign(trade.direction);
  const gain = side * ((side > 0 ? k.high : k.low) - trade.entryPrice);
  if (gain < rule.breakEvenAtr * trade.inputs.trend.dailyAtr) return trade;
  return { ...trade, stopLoss: stopAt(trade, trade.entryPrice * (1 + side * rule.breakEvenCost)) };
}

/** SL của lệnh xu hướng 4H đã dời về hòa vốn. */
export function isBreakEvenStop(trade: AutoTrade): boolean {
  return (
    AUTO_RULES[trade.ruleId].kind === 'TREND_4H' &&
    sign(trade.direction) * (trade.stopLoss - trade.entryPrice) > 0
  );
}

/** SL đã dời khỏi mức ban đầu, tức lệnh đóng vì giá quay đầu. */
export function isTrailedStop(trade: AutoTrade): boolean {
  if (!trade.trail) return false;
  const initial = stopAt(trade, trade.entryPrice - sign(trade.direction) * trade.trail.distance);
  return sign(trade.direction) * (trade.stopLoss - initial) > 0;
}

/**
 * Dò nến đã đóng theo thứ tự thời gian — nhờ vậy lệnh vẫn chốt đúng giá, đúng lúc
 * kể cả khi điện thoại tắt hoặc mất mạng giữa chừng.
 * SL xét theo giá khớp; thanh lý xét theo nến giá mark (`marks`), thiếu nến nào thì dùng giá khớp.
 */
export function applyCandles(trade: AutoTrade, candles: Kline[], marks: Kline[] = []): AutoTrade {
  if (trade.status !== 'OPEN') return trade;
  const long = trade.direction === 'LONG';
  const deadline = deadlineOf(trade);
  const markAt = new Map(marks.map((k) => [k.openTime, k]));
  let next = trade;
  for (const k of candles) {
    // Nến chứa thời điểm vào lệnh có giá trước khi vào → bỏ, đã có kiểm tra giá hiện tại.
    if (k.openTime < trade.entryTime || k.closeTime <= next.checkedUntil) continue;
    if (k.openTime >= deadline) return closeTrade(next, slippedExit(trade.direction, k.open), deadline, 'TIME');
    const liq = liquidationPrice(next);
    const mark = markAt.get(k.openTime) ?? k;
    // Bị thanh lý khi giá nhảy qua mức đó, hoặc chạm mức đó trước khi tới SL.
    const liqFirst = long ? liq > next.stopLoss : liq < next.stopLoss;
    if (long ? (liqFirst ? mark.low : mark.open) <= liq : (liqFirst ? mark.high : mark.open) >= liq) {
      return closeTrade(next, liq, k.closeTime, 'LIQ');
    }
    if (long ? k.low <= next.stopLoss : k.high >= next.stopLoss) {
      const fill = long ? Math.min(k.open, next.stopLoss) : Math.max(k.open, next.stopLoss);
      return closeTrade(next, slippedExit(trade.direction, fill), k.closeTime, 'SL');
    }
    // Một nến chạm cả SL lẫn TP thì tính là chạm SL trước.
    if (hasReachedTarget(next, long ? k.high : k.low)) return closeAtTarget(next, k.closeTime);
    next = { ...moveToBreakEven(trailStop(next, k), k), checkedUntil: k.closeTime, lastPrice: k.close };
  }
  return next;
}

const hasReachedTarget = (trade: AutoTrade, price: number): boolean =>
  trade.takeProfit != null && sign(trade.direction) * (price - trade.takeProfit) >= 0;

const closeAtTarget = (trade: AutoTrade, time: number): AutoTrade =>
  closeTrade(trade, slippedExit(trade.direction, trade.takeProfit!), time, 'TP');

export const isBeyondStop = (trade: AutoTrade, price: number): boolean =>
  trade.direction === 'LONG' ? price <= trade.stopLoss : price >= trade.stopLoss;

/**
 * Giá khớp của lệnh SL đặt sẵn trên sàn: khớp ngay khi giá chạm SL, không đợi app chạy.
 * `minutes` là nến 1 phút từ lần kiểm tra trước; `fill` là giá nếu bán ngay bây giờ,
 * chỉ dùng khi giá đã ở bên kia SL từ trước lúc SL được dời tới đó.
 */
export function restingStopFill(trade: AutoTrade, minutes: Kline[], fill: number): number {
  const long = trade.direction === 'LONG';
  const hit = minutes.find(
    (k) => k.openTime > trade.checkedUntil && isBeyondStop(trade, long ? k.low : k.high),
  );
  if (!hit && isBeyondStop(trade, trade.lastPrice ?? trade.entryPrice)) return fill;
  const from = hit?.open ?? trade.stopLoss;
  return slippedExit(trade.direction, isBeyondStop(trade, from) ? from : trade.stopLoss);
}

export interface PriceFills {
  /** Giá khớp nếu đóng ngay bây giờ. */
  fill?: number;
  /** Giá khớp của SL đặt sẵn trên sàn. */
  stopFill?: number;
  /** Giá mark, để xét thanh lý. */
  mark?: number;
}

/** `price` là giá khớp gần nhất, dùng để xét SL và TP. */
export function applyPrice(
  trade: AutoTrade,
  price: number,
  now: number,
  { fill = slippedExit(trade.direction, price), stopFill = fill, mark = price }: PriceFills = {},
): AutoTrade {
  if (trade.status !== 'OPEN') return trade;
  const long = trade.direction === 'LONG';
  const liq = liquidationPrice(trade);
  if (long ? mark <= liq : mark >= liq) return closeTrade(trade, liq, now, 'LIQ');
  if (isBeyondStop(trade, price)) return closeTrade(trade, stopFill, now, 'SL');
  if (hasReachedTarget(trade, price)) return closeAtTarget(trade, now);
  if (now >= deadlineOf(trade)) return closeTrade(trade, fill, now, 'TIME');
  return { ...trade, lastPrice: price };
}

/** Đóng ở giá khớp hiện tại vì xu hướng đã ngược chiều lệnh. */
export function closeForTrend(trade: AutoTrade, fill: number, now: number): AutoTrade {
  return trade.status === 'OPEN' ? closeTrade(trade, fill, now, 'TREND') : trade;
}

/** Đồng không còn trong danh sách tuần mới. */
export function closeForRebalance(trade: AutoTrade, fill: number, now: number): AutoTrade {
  return trade.status === 'OPEN' ? closeTrade(trade, fill, now, 'REBALANCE') : trade;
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
