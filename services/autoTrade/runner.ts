import { Platform } from 'react-native';
import type { Timeframe, TradeDirection } from '../../constants/scoring';
import { useTradeStore } from '../../store/useTradeStore';
import { useAutoTradeStore } from '../../store/useAutoTradeStore';
import {
  fetchBookTicker,
  fetchExchangeFilters,
  fetchFundingRateHistoryResult,
  fetchKlines,
  fetchMarkPrice,
  fetchMarkPriceKlines,
  fetchMinuteKlines,
  fetchTickerPrice,
  isBinanceTrafficBlocked,
  type ExchangeFilters,
  type Kline,
} from '../binanceApi';
import { presentLocalNotification, PRICE_ALERT_CHANNEL_ID } from '../localNotification';
import {
  AUTO_WALLET_LIST,
  AUTO_WALLETS,
  AUTO_TRADE_BTC,
  AUTO_TRADE_CONFIG as C,
  AUTO_TRADE_SYMBOLS,
  AUTO_RULES,
  CRASH_BOUNCE_SYMBOLS,
  HOUR_MS,
  MINUTE_MS,
  type AutoWalletId,
  type WalletRule,
} from './config';
import {
  addTrade,
  applyCandles,
  applyPrice,
  blockStopped,
  canOpen,
  closeForTrend,
  createAutoTradeState,
  isBeyondStop,
  isBounceUsed,
  openTrade,
  orderNotional,
  restingStopFill,
  slotKey,
} from './engine';
import { FALLBACK_FILTERS, fundingEvents, orderQuantity, slippedExit } from './exchange';
import { applyManualStops, syncTradesToJournal } from './journalBridge';
import { loadRuleSignal } from './signals';
import { isTradeAgainstTrend, lastClosedCandle, stopJournalOrdersAgainstTrend } from './trendStop';
import type { AutoTrade, AutoTradeInputs, AutoTradeState, AutoWallet } from './types';

const FIVE_MIN = 5 * 60_000;
const MAX_CANDLES = 1500;
const MIN_RUN_GAP_MS = 45_000;

/** Khung nến nhỏ nhất còn phủ hết khoảng thời gian app không chạy. */
export function catchUpRequest(gapMs: number): { timeframe: Timeframe; limit: number } {
  const need5m = Math.ceil(gapMs / FIVE_MIN) + 2;
  if (need5m <= MAX_CANDLES) return { timeframe: '5m', limit: need5m };
  return { timeframe: '1h', limit: Math.min(MAX_CANDLES, Math.ceil(gapMs / HOUR_MS) + 2) };
}

/** Hơn 4 ngày dù Binance rút kỳ funding còn 1 giờ; các kỳ cũ hơn đã ghi sẵn trong lệnh. */
const FUNDING_RECORDS = 100;
const FILTERS_TTL_MS = 24 * HOUR_MS;

/** Ghi các kỳ funding vừa qua; chỉ gọi mạng khi đã sang giờ mới. */
async function updateFunding(trade: AutoTrade, now: number): Promise<AutoTrade> {
  const hourStart = Math.floor(now / HOUR_MS) * HOUR_MS;
  if (hourStart <= (trade.fundingCheckedUntil ?? trade.entryTime)) return trade;
  const { records } = await fetchFundingRateHistoryResult(trade.symbol, FUNDING_RECORDS);
  const { events, complete } = fundingEvents(trade, records, now);
  return { ...trade, funding: events, fundingCheckedUntil: complete ? now : trade.fundingCheckedUntil };
}

const ALL_SYMBOLS = [...new Set<string>([...AUTO_TRADE_SYMBOLS, ...CRASH_BOUNCE_SYMBOLS])];

let filtersCache: { at: number; filters: Record<string, ExchangeFilters> } | null = null;

/** Quy định cỡ lệnh hiện hành của sàn; mất mạng thì dùng bản dự phòng. */
async function loadFilters(symbol: string, now: number): Promise<ExchangeFilters | undefined> {
  if (!filtersCache || now - filtersCache.at > FILTERS_TTL_MS) {
    try {
      filtersCache = { at: now, filters: await fetchExchangeFilters(ALL_SYMBOLS) };
    } catch (e) {
      console.warn('[autoTrade] exchangeInfo', e);
    }
  }
  return filtersCache?.filters[symbol] ?? FALLBACK_FILTERS[symbol];
}

/** Giá dùng chung cho mọi ví trong một lượt, để không gọi sàn lặp lại cho cùng một đồng. */
interface StepPrices {
  ticker: (symbol: string) => ReturnType<typeof fetchTickerPrice>;
  book: (symbol: string) => ReturnType<typeof fetchBookTicker>;
  /** Giá mark; undefined khi không tải được, lúc đó xét thanh lý theo giá khớp. */
  mark: (symbol: string) => Promise<number | undefined>;
}

function oncePerSymbol<T>(load: (symbol: string) => Promise<T>): (symbol: string) => Promise<T> {
  const cache = new Map<string, Promise<T>>();
  return (symbol) => {
    const hit = cache.get(symbol) ?? load(symbol);
    cache.set(symbol, hit);
    return hit;
  };
}

/** Giá khớp khi đóng: LONG bán ở giá mua tốt nhất, SHORT mua lại ở giá bán tốt nhất. */
async function exitFill(trade: AutoTrade, price: number, prices: StepPrices): Promise<number> {
  try {
    const book = await prices.book(trade.symbol);
    const fill = trade.direction === 'LONG' ? book.bidPrice : book.askPrice;
    if (!book.fromCache && fill > 0) return fill;
  } catch (e) {
    console.warn('[autoTrade] bookTicker', trade.symbol, e);
  }
  return slippedExit(trade.direction, price);
}

async function loadMarkPrice(symbol: string): Promise<number | undefined> {
  try {
    const { price, fromCache } = await fetchMarkPrice(symbol);
    return !fromCache && price > 0 ? price : undefined;
  } catch (e) {
    console.warn('[autoTrade] premiumIndex', symbol, e);
    return undefined;
  }
}

async function loadMarkCandles(symbol: string, timeframe: Timeframe | '1m', limit: number): Promise<Kline[]> {
  try {
    const res = await fetchMarkPriceKlines(symbol, timeframe, limit);
    return res.fromCache ? [] : res.klines;
  } catch (e) {
    console.warn('[autoTrade] markPriceKlines', symbol, e);
    return [];
  }
}

/** Giá khớp của SL khi giá hiện tại đã vượt qua nó giữa hai lần kiểm tra. */
async function stopFill(trade: AutoTrade, now: number, fill: number): Promise<number> {
  try {
    const minutes = Math.ceil((now - trade.checkedUntil) / 60_000) + 1;
    const res = await fetchMinuteKlines(trade.symbol, minutes);
    if (!res.fromCache) return restingStopFill(trade, res.klines, fill);
  } catch (e) {
    console.warn('[autoTrade] klines 1m', trade.symbol, e);
  }
  return fill;
}

/** Nến đã đóng từ lần kiểm tra trước; NONE là chưa có nến mới, STALE là chỉ có bản lưu cũ. */
async function loadMissedCandles(
  trade: AutoTrade,
  now: number,
): Promise<{ candles: Kline[]; marks: Kline[] } | 'STALE' | 'NONE'> {
  const gap = now - trade.checkedUntil;
  // Bắt đáy chạy lúc giá giật mạnh, nên dò từng phút để biết chạm SL hay TP trước.
  const minutes = Math.ceil(gap / MINUTE_MS) + 1;
  if (AUTO_RULES[trade.ruleId].kind === 'CRASH_BOUNCE' && minutes <= MAX_CANDLES) {
    if (gap < MINUTE_MS) return 'NONE';
    const res = await fetchMinuteKlines(trade.symbol, minutes);
    if (res.fromCache) return 'STALE';
    return { candles: res.klines, marks: await loadMarkCandles(trade.symbol, '1m', minutes) };
  }
  if (gap < FIVE_MIN) return 'NONE';
  const { timeframe, limit } = catchUpRequest(gap);
  const res = await fetchKlines(trade.symbol, timeframe, limit);
  if (res.fromCache) return 'STALE';
  return { candles: res.klines, marks: await loadMarkCandles(trade.symbol, timeframe, limit) };
}

async function updateOpenTrade(open: AutoTrade, now: number, prices: StepPrices): Promise<AutoTrade> {
  // Funding trước: lệnh có thể đóng ngay bên dưới và cần đủ các kỳ đã qua.
  const trade = await updateFunding(open, now);
  let next = trade;
  const missed = await loadMissedCandles(trade, now);
  // Dữ liệu cache không chứng minh được khoảng thời gian vừa qua → chờ lượt sau.
  if (missed === 'STALE') return trade;
  if (missed !== 'NONE') {
    next = applyCandles(trade, missed.candles, missed.marks);
    if (next.status !== 'OPEN') return next;
  }
  const ticker = await prices.ticker(trade.symbol);
  if (ticker.fromCache) return next;
  const fill = await exitFill(trade, ticker.price, prices);
  next = applyPrice(next, ticker.price, now, {
    fill,
    stopFill: isBeyondStop(next, ticker.price) ? await stopFill(next, now, fill) : fill,
    mark: await prices.mark(trade.symbol),
  });
  if (next.status !== 'OPEN') return next;
  return (await isTradeAgainstTrend(trade, now)) ? closeForTrend(next, fill, now) : next;
}

async function notifyTrade(trade: AutoTrade): Promise<void> {
  const coin = trade.symbol.replace('USDT', '');
  const opened = trade.status === 'OPEN';
  const tag = `[Mô phỏng · ${AUTO_WALLETS[trade.walletId].shortName}]`;
  const stopNote = trade.trail ? 'SL chạy theo giá, bắt đầu ở' : 'SL ở';
  const targetNote = trade.takeProfit
    ? ` · TP ở ${trade.takeProfit.toPrecision(6)} · giữ tối đa ${(trade.maxHoldMs ?? 0) / HOUR_MS} giờ`
    : '';
  await presentLocalNotification({
    title: opened
      ? `${tag} Đã vào ${trade.direction} ${coin}`
      : `${tag} Đã đóng ${coin}: ${trade.status === 'WIN' ? 'thắng' : 'thua'}`,
    body: opened
      ? `Giá vào ${trade.entryPrice} · ${stopNote} ${trade.stopLoss.toPrecision(6)}${targetNote}`
      : `Lãi/lỗ sau phí và funding: ${(trade.pnlUsdt ?? 0).toFixed(2)} USDT`,
    channelId: PRICE_ALERT_CHANNEL_ID,
    data: { type: 'auto-trade', id: trade.id },
  }).catch(() => false);
}

interface WalletStep {
  wallet: AutoWallet;
  changed: AutoTrade[];
}

type ReportError = (symbol: string, e: unknown) => void;

async function updateOpenTrades(
  wallet: AutoWallet,
  now: number,
  prices: StepPrices,
  fail: ReportError,
): Promise<WalletStep> {
  const trades: AutoTrade[] = [];
  const changed: AutoTrade[] = [];
  for (const trade of wallet.trades) {
    if (trade.status !== 'OPEN') {
      trades.push(trade);
      continue;
    }
    try {
      const updated = await updateOpenTrade(trade, now, prices);
      if (updated.status !== 'OPEN') changed.push(updated);
      trades.push(updated);
    } catch (e) {
      fail(trade.symbol, e);
      trades.push(trade);
    }
  }
  return { wallet: blockStopped({ ...wallet, trades }, changed), changed };
}

/** Lệnh mới theo tín hiệu, hoặc null nếu sàn sẽ từ chối vì nhỏ hơn mức tối thiểu. */
async function placeTrade(
  walletId: AutoWalletId,
  { rule, marginRatio, leverage }: WalletRule,
  wallet: AutoWallet,
  symbol: string,
  candle: number,
  signal: { direction: TradeDirection; inputs: AutoTradeInputs },
  now: number,
  prices: StepPrices,
): Promise<AutoTrade | null> {
  const book = await prices.book(symbol);
  if (book.fromCache) throw new Error('chưa lấy được giá mua/bán hiện tại');
  const price = signal.direction === 'LONG' ? book.askPrice : book.bidPrice;
  const filters = await loadFilters(symbol, now);
  if (!filters) throw new Error('chưa lấy được quy định cỡ lệnh của sàn');
  if (!(price > 0)) return null;
  const quantity = orderQuantity(orderNotional(wallet, marginRatio, leverage), price, filters);
  if (quantity == null) return null;
  return openTrade({
    walletId,
    rule,
    symbol,
    direction: signal.direction,
    signalCandle: candle,
    price,
    inputs: signal.inputs,
    marginUsdt: (quantity * price) / leverage,
    leverage,
    tickSize: filters.tickSize,
    now,
  });
}

/** Xét nến vừa đóng cho từng đồng, theo thứ tự chữ cái như lúc backtest. */
async function enterNewTrades(
  walletId: AutoWalletId,
  walletRule: WalletRule,
  start: AutoWallet,
  now: number,
  prices: StepPrices,
  fail: ReportError,
): Promise<WalletStep> {
  const { rule } = walletRule;
  const candle = lastClosedCandle(now, rule.candleMs);
  const changed: AutoTrade[] = [];
  let wallet = start;
  if (now - (candle + rule.candleMs) > C.entryWindowMs) return { wallet, changed };

  const isDue = (symbol: string) => (start.processed[slotKey(rule.id, symbol)] ?? 0) < candle;
  const due = rule.symbols.filter(isDue);
  // Nhiều đồng, nến ngắn: tải song song để đồng cuối danh sách không vào lệnh trễ.
  if (rule.kind === 'CRASH_BOUNCE') {
    await Promise.allSettled(due.map((symbol) => loadRuleSignal(rule, symbol, candle)));
  }

  for (const symbol of due) {
    const slot = slotKey(rule.id, symbol);
    try {
      const signal = await loadRuleSignal(rule, symbol, candle);
      if (!signal) continue;
      const { direction, inputs } = signal;
      const blocked = { ...wallet.blocked };
      if (direction && blocked[slot] !== direction) delete blocked[slot];
      const trade =
        direction &&
        !blocked[slot] &&
        !isBounceUsed(wallet.trades, rule.id, symbol, inputs) &&
        canOpen(wallet.trades, rule.id, symbol, direction)
          ? await placeTrade(walletId, walletRule, wallet, symbol, candle, { direction, inputs }, now, prices)
          : null;
      if (trade) changed.push(trade);
      wallet = {
        ...wallet,
        blocked,
        trades: trade ? addTrade(wallet.trades, trade) : wallet.trades,
        processed: { ...wallet.processed, [slot]: candle },
      };
    } catch (e) {
      fail(symbol, e);
    }
  }
  return { wallet, changed };
}

function newlyMissedHours(before: AutoWallet, after: AutoWallet): number {
  const slot = slotKey('A', AUTO_TRADE_BTC);
  const [from, to] = [before.processed[slot], after.processed[slot]];
  if (from == null || to == null || to === from) return 0;
  return Math.max(0, Math.round((to - from) / HOUR_MS) - 1);
}

/** Một nhịp thuần logic cho mọi ví: chốt lệnh đang mở trước, rồi mới xét tín hiệu mới. */
export async function stepAutoTrade(
  prev: AutoTradeState,
  now: number,
): Promise<{ state: AutoTradeState; changed: AutoTrade[] }> {
  const errors = new Set<string>();
  const changed: AutoTrade[] = [];
  const fail: ReportError = (symbol, e) =>
    errors.add(`${symbol}: ${e instanceof Error ? e.message : String(e)}`);
  const prices: StepPrices = {
    ticker: oncePerSymbol(fetchTickerPrice),
    book: oncePerSymbol(fetchBookTicker),
    mark: oncePerSymbol(loadMarkPrice),
  };

  const wallets = { ...prev.wallets };
  for (const { id, rules } of AUTO_WALLET_LIST) {
    let step = await updateOpenTrades(wallets[id], now, prices, fail);
    changed.push(...step.changed);
    for (const walletRule of rules) {
      step = await enterNewTrades(id, walletRule, step.wallet, now, prices, fail);
      changed.push(...step.changed);
    }
    wallets[id] = step.wallet;
  }

  return {
    state: {
      ...prev,
      wallets,
      missedHours: prev.missedHours + newlyMissedHours(prev.wallets[1], wallets[1]),
      lastRunAt: now,
      lastError: errors.size > 0 ? [...errors].join(' · ') : null,
    },
    changed,
  };
}

/** Bộ nhớ máy lỗi thì kết quả vẫn còn trong RAM: báo lỗi lên màn hình và vẫn tải lên cho app web. */
async function reportStorageError(write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (e) {
    console.error('[autoTrade] không lưu được vào bộ nhớ máy', e);
    const lastError = `Không lưu được vào bộ nhớ điện thoại: ${e instanceof Error ? e.message : String(e)}`;
    useAutoTradeStore.setState(({ state }) => (state ? { state: { ...state, lastError } } : {}));
  }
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
    await stopJournalOrdersAgainstTrend(now);
    const before = applyManualStops(
      saved ?? createAutoTradeState(now),
      useTradeStore.getState().aiTradeJournal,
    );
    const { state, changed } = await stepAutoTrade(before, now);
    // Lưu trước rồi mới ghi nhật ký: nếu app bị tắt giữa chừng, lượt sau ghi bù phần thiếu.
    await reportStorageError(() => store.save(state));
    await reportStorageError(() => syncTradesToJournal(state));
    for (const trade of changed) await notifyTrade(trade);
    const { syncOnAction } = await import('../driveSyncService');
    await syncOnAction('AUTO_TRADE_UPDATED');
  } finally {
    running = false;
  }
}
