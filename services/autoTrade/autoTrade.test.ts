import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Kline } from '../binanceApi';
import { AUTO_TRADE_CONFIG as C, HOUR_MS } from './config';
import {
  applyCandles,
  applyPrice,
  canOpen,
  computeAutoTradeStats,
  createAutoTradeState,
  openTrade,
} from './engine';
import { computeSnapshot, isAgainstTrend, resolveSignal } from './strategy';
import type { StrategySnapshot } from './types';

const fetchKlines = vi.fn();
const fetchTickerPrice = vi.fn();
const fetchFunding = vi.fn();
const fetchFilters = vi.fn();
/** Chênh lệch mua/bán mỗi phía so với giá khớp gần nhất. */
let halfSpread = 0;
vi.mock('../binanceApi', () => ({
  fetchKlines: (...a: unknown[]) => fetchKlines(...a),
  fetchTickerPrice: (...a: unknown[]) => fetchTickerPrice(...a),
  fetchBookTicker: async (...a: unknown[]) => {
    const { price, fromCache } = await fetchTickerPrice(...a);
    return { bidPrice: price - halfSpread, askPrice: price + halfSpread, fromCache };
  },
  fetchFundingRateHistoryResult: (...a: unknown[]) => fetchFunding(...a),
  fetchExchangeFilters: (...a: unknown[]) => fetchFilters(...a),
  isBinanceTrafficBlocked: () => false,
}));
vi.mock('../localNotification', () => ({
  presentLocalNotification: vi.fn(async () => true),
  PRICE_ALERT_CHANNEL_ID: 'x',
}));

vi.mock('../driveSyncService', () => ({ syncOnAction: vi.fn(async () => undefined) }));

import {
  computeTradeCosts,
  FALLBACK_FILTERS,
  fundingEvents,
  liquidationPrice,
  orderQuantity,
  slippedExit,
} from './exchange';
import { settleAutoTrade } from './settle';
import { useAutoTradeStore } from '../../store/useAutoTradeStore';
import { applyManualStops, toJournalEntry } from './journalBridge';
import { catchUpRequest, runAutoTrade, stepAutoTrade } from './runner';
import { clearSnapshotCache, TREND_STOP_REASON } from './trendStop';

const T0 = 1_790_000_000_000 - (1_790_000_000_000 % HOUR_MS);
const M5 = 300_000;

function candle(openTime: number, o: number, h: number, l: number, c: number, span = M5): Kline {
  return {
    openTime, open: o, high: h, low: l, close: c, volume: 1,
    closeTime: openTime + span - 1, quoteVolume: 1, trades: 1,
  };
}

const SNAP: StrategySnapshot = { close: 100, emaFast: 1, emaSlow: 1, rsi: 30, atr: 1 };

const base = (direction: 'LONG' | 'SHORT' = 'LONG', symbol = 'SOLUSDT') =>
  openTrade({
    symbol, direction, signalCandle: T0 - HOUR_MS, price: 100, inputs: { coin: SNAP, btc: SNAP },
    marginUsdt: 6, leverage: 5, tickSize: 0.0001, now: T0,
  });

const H8 = 8 * HOUR_MS;
const FUNDING_AT = Math.ceil((T0 + 1) / H8) * H8;
const fundingRecord = (fundingTime: number, fundingRate = 0.0001, markPrice = 100) => ({
  symbol: 'SOLUSDT', fundingTime, fundingRate, markPrice,
});

beforeEach(() => {
  clearSnapshotCache();
  halfSpread = 0;
  fetchFilters.mockReset().mockResolvedValue(FALLBACK_FILTERS);
  fetchFunding.mockReset().mockResolvedValue({
    records: [fundingRecord(FUNDING_AT - 2 * H8), fundingRecord(FUNDING_AT - H8)],
  });
});

describe('exit logic', () => {
  it('starts the stop 4 ATR away, without a TP', () => {
    expect(base()).toMatchObject({ stopLoss: 96, trail: { distance: 4, bestPrice: 100 } });
    expect(base('SHORT').stopLoss).toBe(104);
    expect(base().takeProfit).toBeUndefined();
  });

  it('moves the stop with the best price, only when an hour completes and never back', () => {
    const lastOfHour = T0 + HOUR_MS - M5;
    const mid = applyCandles(base(), [candle(T0, 100, 110, 99, 109)]);
    expect(mid).toMatchObject({ stopLoss: 96, trail: { bestPrice: 110 } });
    const up = applyCandles(mid, [candle(lastOfHour, 109, 109, 107, 108)]);
    expect(up.stopLoss).toBe(106);
    const back = applyCandles(up, [candle(lastOfHour + HOUR_MS, 108, 108.5, 106.5, 107)]);
    expect(back).toMatchObject({ status: 'OPEN', stopLoss: 106 });
    const short = applyCandles(base('SHORT'), [candle(T0, 100, 101, 90, 91, HOUR_MS)]);
    expect(short.stopLoss).toBe(94);
  });

  it('closes in profit when price turns back to the moved stop', () => {
    const up = applyCandles(base(), [candle(T0, 100, 110, 99, 109, HOUR_MS)]);
    const t = applyPrice(up, 105.9, T0 + HOUR_MS + 1);
    expect(t).toMatchObject({ status: 'WIN', exitReason: 'SL' });
    // 30 USDT vị thế = 0,3 coin; phí 0,05% trên giá trị khớp của từng chiều.
    const exit = 105.9 * 0.9998;
    expect(t.exitPrice).toBeCloseTo(exit, 8);
    expect(t.pnlUsdt).toBeCloseTo(0.3 * (exit - 100) - 0.0005 * 0.3 * (100 + exit), 8);
  });

  it('fills worse than the stop on a gap', () => {
    expect(applyCandles(base(), [candle(T0, 100, 102, 95, 101)])).toMatchObject({
      status: 'LOSS', exitReason: 'SL', exitPrice: slippedExit('LONG', 96),
    });
    expect(applyCandles(base('SHORT'), [candle(T0, 106, 107, 105, 106)]).exitPrice).toBe(slippedExit('SHORT', 106));
  });

  it('still closes older trades at their own TP', () => {
    const { trail: _trail, ...old } = { ...base(), takeProfit: 100.75 };
    expect(applyCandles(old, [candle(T0, 100, 101, 99, 100.5, HOUR_MS)])).toMatchObject({
      status: 'WIN', exitReason: 'TP', exitPrice: 100.75, stopLoss: 96,
    });
    expect(applyPrice(old, 101, T0 + 1).exitReason).toBe('TP');
  });

  it('ignores the candle that started before entry', () => {
    const t = applyCandles({ ...base(), entryTime: T0 + 60_000, checkedUntil: T0 + 60_000 }, [
      candle(T0, 100, 120, 80, 100),
    ]);
    expect(t.status).toBe('OPEN');
  });

  it('uses the first level touched after an outage, not the latest price', () => {
    const t = applyCandles(base(), [
      candle(T0, 100, 100.2, 99, 100),
      candle(T0 + M5, 100, 100, 95, 99),
      candle(T0 + 2 * M5, 99, 120, 99, 120),
    ]);
    expect(t).toMatchObject({ exitReason: 'SL', exitTime: T0 + 2 * M5 - 1 });
  });

  it('closes by time after 48 hours', () => {
    expect(applyPrice(base(), 100.1, T0 + C.maxHoldMs)).toMatchObject({ exitReason: 'TIME' });
    expect(applyCandles(base(), [candle(T0 + C.maxHoldMs, 99, 120, 80, 100)])).toMatchObject({
      exitReason: 'TIME', exitPrice: slippedExit('LONG', 99),
    });
  });
});

describe('Binance costs', () => {
  const hold = (t: ReturnType<typeof base>, rate: number) =>
    fundingEvents(t, [fundingRecord(FUNDING_AT - H8), fundingRecord(FUNDING_AT, rate, 110)], FUNDING_AT + 1);

  it('charges longs and pays shorts on a positive rate, by mark price notional', () => {
    expect(hold(base('LONG'), 0.0001).events).toEqual([
      { time: FUNDING_AT, rate: 0.0001, amount: expect.closeTo(-0.3 * 110 * 0.0001, 10) },
    ]);
    expect(hold(base('SHORT'), 0.0001).events[0]!.amount).toBeCloseTo(0.0033, 10);
    expect(hold(base('LONG'), -0.0001).events[0]!.amount).toBeCloseTo(0.0033, 10);
  });

  it('estimates a settlement that is not published yet and says so', () => {
    const records = [fundingRecord(FUNDING_AT - 2 * H8 + 3), fundingRecord(FUNDING_AT - H8 + 5, 0.0002)];
    const r = fundingEvents(base(), records, FUNDING_AT + 1000);
    expect(r.complete).toBe(false);
    expect(r.events).toHaveLength(1);
    expect(r.events[0]!.amount).toBeCloseTo(-0.3 * 100 * 0.0002, 10);
    expect(fundingEvents(base(), records, FUNDING_AT - 1)).toEqual({ events: [], complete: true });
  });

  it('adds funding to the result, but not a settlement after the exit', () => {
    const paid = (time: number) => ({ ...base(), funding: [{ time, rate: 0.01, amount: -1 }] });
    const plain = applyPrice(base(), 95, T0 + 1000).pnlUsdt!;
    expect(applyPrice(paid(T0 + 500), 95, T0 + 1000).pnlUsdt).toBeCloseTo(plain - 1, 8);
    expect(applyPrice(paid(T0 + 2000), 95, T0 + 1000).pnlUsdt).toBeCloseTo(plain, 8);
  });

  it('rounds size down and refuses orders Binance would refuse', () => {
    expect(orderQuantity(49.15, 5.962, FALLBACK_FILTERS.AVAXUSDT!)).toBe(8);
    expect(orderQuantity(49.15, 49_067, FALLBACK_FILTERS.BTCUSDT!)).toBeNull();
    expect(orderQuantity(100, 49_067, FALLBACK_FILTERS.BTCUSDT!)).toBe(0.002);
    expect(orderQuantity(15, 1557, FALLBACK_FILTERS.ETHUSDT!)).toBeNull();
  });

  it('liquidates before a stop that is further away and loses only the margin', () => {
    const wide = { ...base(), stopLoss: 70 };
    const liq = liquidationPrice(wide);
    expect(liq).toBeCloseTo(80 / 0.99, 8);
    const t = applyCandles(wide, [candle(T0, 100, 100, 75, 90)]);
    expect(t).toMatchObject({ status: 'LOSS', exitReason: 'LIQ', exitPrice: liq });
    expect(t.pnlUsdt).toBeCloseTo(-6 - 0.015, 8);
    expect(applyCandles(base(), [candle(T0, 100, 100, 75, 90)]).exitReason).toBe('SL');
    expect(applyCandles(base(), [candle(T0, 78, 80, 75, 79)]).exitReason).toBe('LIQ');
    expect(applyPrice(base('SHORT'), 130, T0 + 1).exitReason).toBe('LIQ');
  });
});

describe('limits and stats', () => {
  it('allows one trade per coin and three per direction', () => {
    const open = ['AVAXUSDT', 'BNBUSDT', 'BTCUSDT'].map((s) => base('LONG', s));
    expect(canOpen(open, 'BTCUSDT', 'SHORT')).toBe(false);
    expect(canOpen(open, 'ETHUSDT', 'LONG')).toBe(false);
    expect(canOpen(open, 'ETHUSDT', 'SHORT')).toBe(true);
  });

  it('computes win rate and drawdown', () => {
    const mk = (pnlUsdt: number, i: number) => ({
      ...base(), exitTime: i, pnlUsdt,
      status: pnlUsdt > 0 ? ('WIN' as const) : ('LOSS' as const),
    });
    const s = computeAutoTradeStats([mk(1, 1), mk(-3, 2), mk(1, 3), base()]);
    expect(s).toMatchObject({ closed: 3, wins: 2, losses: 1, pnlUsdt: -1, maxDrawdown: 3 });
  });
});

describe('signal', () => {
  const up: StrategySnapshot = { close: 110, emaFast: 108, emaSlow: 100, rsi: 30, atr: 1 };
  const down: StrategySnapshot = { close: 90, emaFast: 92, emaSlow: 100, rsi: 70, atr: 1 };
  it('needs coin trend, pullback and BTC trend to agree', () => {
    expect(resolveSignal(up, up)).toBe('LONG');
    expect(resolveSignal(down, down)).toBe('SHORT');
    expect(resolveSignal(up, down)).toBeNull();
    expect(resolveSignal({ ...up, rsi: 40 }, up)).toBeNull();
  });
  it('is against the trend when either the coin or BTC has turned', () => {
    const up = { ...SNAP, emaFast: 2 };
    const down = { ...SNAP, emaFast: 0.5 };
    expect(isAgainstTrend('LONG', up, up)).toBe(false);
    expect(isAgainstTrend('LONG', down, up)).toBe(true);
    expect(isAgainstTrend('LONG', up, down)).toBe(true);
    expect(isAgainstTrend('SHORT', down, down)).toBe(false);
    expect(isAgainstTrend('SHORT', down, up)).toBe(true);
  });

  it('refuses short history', () => {
    expect(computeSnapshot([candle(T0, 1, 1, 1, 1)])).toBeNull();
  });
});

describe('stepAutoTrade', () => {
  const settings = { accountSize: 50, leverage: 5 };
  // Tăng đều rồi giảm mạnh vài nến: EMA50 > EMA200, RSI thấp.
  const pullback = (lastOpen: number) => {
    const n = 1000;
    let p = 100;
    return Array.from({ length: n }, (_, i) => {
      const o = p;
      p = i >= n - 6 ? p * 0.99 : p * 1.002;
      return candle(lastOpen - (n - 1 - i) * HOUR_MS, o, Math.max(o, p), Math.min(o, p), p, HOUR_MS);
    });
  };
  beforeEach(() => {
    fetchKlines.mockReset().mockImplementation(async () => ({ klines: pullback(T0 - HOUR_MS), fromCache: false }));
    fetchTickerPrice.mockReset().mockResolvedValue({ price: 600, fromCache: false });
  });

  it('opens at most three, once per candle', async () => {
    const now = T0 + 60_000;
    const a = await stepAutoTrade(createAutoTradeState(50, now), settings, now);
    expect(a.state.lastError).toBeNull();
    expect(a.state.trades).toHaveLength(3);
    const b = await stepAutoTrade(a.state, settings, now + 60_000);
    expect(b.state.trades).toHaveLength(3);
  });

  it('does not enter when late or on stale candles', async () => {
    const s = createAutoTradeState(50, T0);
    expect((await stepAutoTrade(s, settings, T0 + C.entryWindowMs + 1)).state.trades).toHaveLength(0);
    fetchKlines.mockResolvedValue({ klines: pullback(T0 - 2 * HOUR_MS), fromCache: true });
    const stale = await stepAutoTrade(s, settings, T0 + 1000);
    expect(stale.state.trades).toHaveLength(0);
    expect(stale.state.processed).toEqual({});
  });

  it('keeps managing open trades and survives network errors', async () => {
    const s = { ...createAutoTradeState(50, T0), trades: [base()] };
    fetchTickerPrice.mockResolvedValue({ price: 95, fromCache: false });
    fetchTickerPrice.mockRejectedValueOnce(new Error('offline'));
    const off = await stepAutoTrade(s, settings, T0 + 60_000);
    expect(off.state.trades[0]!.status).toBe('OPEN');
    expect(off.state.lastError).toContain('offline');
    const on = await stepAutoTrade(off.state, settings, T0 + 120_000);
    expect(on.state.trades[0]).toMatchObject({ status: 'LOSS', exitReason: 'SL' });
  });

  it('sizes new trades from equity updated by the trade that just closed', async () => {
    const lost = { ...base('LONG', 'XRPUSDT'), marginUsdt: 100 };
    const s = { ...createAutoTradeState(50, T0), trades: [lost] };
    fetchTickerPrice.mockResolvedValue({ price: 95, fromCache: false });
    const { state } = await stepAutoTrade(s, settings, T0 + 60_000);
    const closed = state.trades[0]!;
    const opened = state.trades.find((t) => t.status === 'OPEN')!;
    expect(closed.pnlUsdt).toBeLessThan(0);
    // Làm tròn xuống theo bước khối lượng của sàn.
    const target = (50 + closed.pnlUsdt!) * 0.1765;
    const step = (FALLBACK_FILTERS[opened.symbol]!.stepSize * opened.entryPrice) / 5;
    expect(opened.marginUsdt).toBeLessThanOrEqual(target);
    expect(opened.marginUsdt).toBeGreaterThan(target - step);
    expect(opened).toMatchObject({ strategyId: C.strategyId, inputs: { coin: { atr: expect.any(Number) } } });
  });

  it('closes a trade that is against the trend, at the current price', async () => {
    const s = { ...createAutoTradeState(50, T0), trades: [base('SHORT')] };
    fetchTickerPrice.mockResolvedValue({ price: 100.5, fromCache: false });
    const late = T0 + C.entryWindowMs + 1;
    const { state } = await stepAutoTrade(s, settings, late);
    expect(state.trades[0]).toMatchObject({ status: 'LOSS', exitReason: 'TREND', exitPrice: 100.5 });
  });

  it('does not stop on trend while the latest candle is missing', async () => {
    fetchKlines.mockResolvedValue({ klines: pullback(T0 - 2 * HOUR_MS), fromCache: false });
    fetchTickerPrice.mockResolvedValue({ price: 100.5, fromCache: false });
    const s = { ...createAutoTradeState(50, T0), trades: [base('SHORT')] };
    const { state } = await stepAutoTrade(s, settings, T0 + 60_000);
    expect(state.trades[0]!.status).toBe('OPEN');
  });

  it('buys at the ask, sells at the bid and rounds like the exchange', async () => {
    halfSpread = 0.05;
    const now = T0 + 60_000;
    const { state } = await stepAutoTrade(createAutoTradeState(50, now), settings, now);
    for (const t of state.trades) {
      expect(t.entryPrice).toBe(600.05);
      const units = (t.marginUsdt * 5) / t.entryPrice / FALLBACK_FILTERS[t.symbol]!.stepSize;
      expect(units).toBeCloseTo(Math.round(units), 6);
    }
    fetchTickerPrice.mockResolvedValue({ price: 500, fromCache: false });
    const { changed } = await stepAutoTrade(state, settings, now + 60_000);
    expect(changed.filter((t) => t.status !== 'OPEN').map((t) => t.exitPrice)).toEqual([499.95, 499.95, 499.95]);
  });

  it('skips a coin whose minimum order is above the capital, once per candle', async () => {
    const now = T0 + 60_000;
    const { state } = await stepAutoTrade(createAutoTradeState(1, now), { accountSize: 1, leverage: 5 }, now);
    expect(state.trades).toHaveLength(0);
    expect(state.lastError).toBeNull();
    expect(state.processed.BTCUSDT).toBe(T0 - HOUR_MS);
  });

  it('records funding once per settlement and retries an unpublished one', async () => {
    fetchTickerPrice.mockResolvedValue({ price: 100, fromCache: false });
    const at = FUNDING_AT + 60_000;
    let s = { ...createAutoTradeState(50, T0), trades: [{ ...base(), checkedUntil: at }] };
    s = (await stepAutoTrade(s, settings, at)).state as typeof s;
    expect(s.trades[0]!.funding).toHaveLength(1);
    expect(s.trades[0]!.fundingCheckedUntil).toBeUndefined();
    fetchFunding.mockResolvedValue({ records: [fundingRecord(FUNDING_AT - H8), fundingRecord(FUNDING_AT, -0.0003)] });
    s = (await stepAutoTrade(s, settings, at + 60_000)).state as typeof s;
    expect(s.trades[0]!.funding).toEqual([{ time: FUNDING_AT, rate: -0.0003, amount: expect.closeTo(0.009, 10) }]);
    const calls = fetchFunding.mock.calls.length;
    await stepAutoTrade(s, settings, at + 120_000);
    expect(fetchFunding.mock.calls.length).toBe(calls);
  });

  it('picks a candle size that covers the outage', () => {
    expect(catchUpRequest(HOUR_MS).timeframe).toBe('5m');
    expect(catchUpRequest(30 * 24 * HOUR_MS)).toEqual({ timeframe: '1h', limit: 722 });
  });
});

describe('journal bridge', () => {
  it('shows an auto trade as an AUTO entry with the same net PnL', () => {
    const trade = { ...base(), marginUsdt: 10 };
    const entry = toJournalEntry(trade, 50);
    expect(entry).toMatchObject({
      id: trade.id, strategySource: 'AUTO', accountSizeAtEntry: 50, outcome: { status: 'OPEN' },
      plan: { slActual: 96, tp1Actual: 0, sizeActual: 10 },
    });
    expect(entry.plan.openReason).toContain(C.strategyId);
    const closed = applyCandles(trade, [candle(T0, 100, 101, 95, 100.5)]);
    useAutoTradeStore.setState({ state: { ...createAutoTradeState(50, T0), trades: [closed] } });
    expect(settleAutoTrade(trade.id, 1)).toMatchObject({ exitPrice: closed.exitPrice });
    expect(settleAutoTrade(trade.id, 1)!.pnlUSDT).toBeCloseTo(closed.pnlUsdt!, 2);
  });

  it('follows a manual STOP from the table and leaves other trades alone', () => {
    const [a, b] = [base('LONG', 'SOLUSDT'), base('LONG', 'BNBUSDT')];
    const stopped = {
      ...toJournalEntry(a, 50),
      outcome: { status: 'LOSS' as const, exitPrice: 99, exitTimestamp: T0 + 1, pnlUSDT: -0.3 },
    };
    const out = applyManualStops([a, b], [stopped, toJournalEntry(b, 50)]);
    expect(out[0]).toMatchObject({ status: 'LOSS', exitReason: 'MANUAL', pnlUsdt: -0.3 });
    expect(out[1]).toBe(b);
  });
});

describe('runAutoTrade end to end', () => {
  it('opens in the journal, closes when price turns and moves the capital by the net PnL', async () => {
    const { Platform } = await import('react-native');
    const os = Platform.OS;
    Platform.OS = 'android';
    vi.useFakeTimers({ now: T0 + 60_000, toFake: ['Date'] });
    try {
      const { useTradeStore } = await import('../../store/useTradeStore');
      const store = () => useTradeStore.getState();
      await store().hydrate();
      await store().updateCapital(50);
      let p = 100;
      const klines = Array.from({ length: 1000 }, (_, i) => {
        const o = p;
        p = i >= 994 ? p * 0.99 : p * 1.002;
        return candle(T0 - (1000 - i) * HOUR_MS, o, Math.max(o, p), Math.min(o, p), p, HOUR_MS);
      });
      fetchKlines.mockReset().mockResolvedValue({ klines, fromCache: false });
      fetchTickerPrice.mockReset().mockResolvedValue({ price: 600, fromCache: false });
      await runAutoTrade();
      const auto = () => store().aiTradeJournal.filter((e) => e.strategySource === 'AUTO');
      expect(auto().map((e) => e.outcome.status)).toEqual(['OPEN', 'OPEN', 'OPEN']);

      // Giá lên tới 720 trong giờ đầu rồi quay về 660: SL đã dời lên trên giá vào.
      vi.setSystemTime(T0 + HOUR_MS + 6 * 60_000);
      const m5 = Array.from({ length: 13 }, (_, i) => candle(T0 + i * M5, 600, 720, 600, 715));
      fetchKlines.mockImplementation(async (_s: string, tf: string) => ({
        klines: tf === '5m' ? m5.slice(0, 12) : [...klines, candle(T0, 600, 720, 600, 715, HOUR_MS)],
        fromCache: false,
      }));
      fetchTickerPrice.mockResolvedValue({ price: 660, fromCache: false });
      await runAutoTrade();
      expect(auto().map((e) => e.outcome.status)).toEqual(['WIN', 'WIN', 'WIN']);
      const pnl = auto().reduce((sum, e) => sum + e.outcome.pnlUSDT!, 0);
      expect(pnl).toBeGreaterThan(0);
      expect(auto()[0]!.outcome.closeReason).toContain('giá quay đầu');
      expect(store().settings.accountSize).toBeCloseTo(50 + pnl, 2);

      vi.setSystemTime(T0 + HOUR_MS + 7 * 60_000);
      await runAutoTrade();
      expect(auto()).toHaveLength(3);
      expect(store().settings.accountSize).toBeCloseTo(50 + pnl, 2);

      // Lệnh không phải AUTO: ngược xu hướng thì hủy (chờ) / đóng (đang chạy), thuận thì giữ.
      const other = (id: string, direction: 'LONG' | 'SHORT', status: 'PENDING' | 'OPEN') => {
        const e = toJournalEntry({ ...base(direction), id, entryPrice: 700, marginUsdt: 10 }, 50);
        return { ...e, strategySource: undefined, outcome: { ...e.outcome, status } };
      };
      useTradeStore.setState({
        aiTradeJournal: [
          ...store().aiTradeJournal,
          other('p-short', 'SHORT', 'PENDING'),
          other('o-short', 'SHORT', 'OPEN'),
          other('p-long', 'LONG', 'PENDING'),
          other('o-long', 'LONG', 'OPEN'),
        ],
      });
      const before = store().settings.accountSize;
      fetchTickerPrice.mockResolvedValue({ price: 707, fromCache: false });
      vi.setSystemTime(T0 + HOUR_MS + 8 * 60_000);
      await runAutoTrade();
      const get = (id: string) => store().aiTradeJournal.find((e) => e.id === id)!.outcome;
      expect(get('p-short')).toMatchObject({ status: 'CANCELLED', closeReason: TREND_STOP_REASON });
      expect(get('o-short')).toMatchObject({ status: 'LOSS', exitPrice: 707, closeReason: TREND_STOP_REASON });
      expect(get('p-long').status).toBe('PENDING');
      expect(get('o-long').status).toBe('OPEN');
      expect(store().settings.accountSize).toBeCloseTo(before + get('o-short').pnlUSDT!, 2);
    } finally {
      vi.useRealTimers();
      Platform.OS = os;
    }
  });
});
