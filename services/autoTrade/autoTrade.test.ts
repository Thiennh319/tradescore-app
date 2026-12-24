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
import { computeSnapshot, resolveSignal } from './strategy';
import type { StrategySnapshot } from './types';

const fetchKlines = vi.fn();
const fetchTickerPrice = vi.fn();
vi.mock('../binanceApi', () => ({
  fetchKlines: (...a: unknown[]) => fetchKlines(...a),
  fetchTickerPrice: (...a: unknown[]) => fetchTickerPrice(...a),
  isBinanceTrafficBlocked: () => false,
}));
vi.mock('../localNotification', () => ({
  presentLocalNotification: vi.fn(async () => true),
  PRICE_ALERT_CHANNEL_ID: 'x',
}));

vi.mock('../driveSyncService', () => ({ syncOnAction: vi.fn(async () => undefined) }));

import { applyManualStops, toJournalEntry } from './journalBridge';
import { computeTradePnl } from '../journalService';
import { catchUpRequest, runAutoTrade, stepAutoTrade } from './runner';
import { clearSnapshotCache } from './trendStop';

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
    marginUsdt: 6, leverage: 5, now: T0,
  });

beforeEach(() => clearSnapshotCache());

describe('exit logic', () => {
  it('sets SL at 4 ATR and TP at 0.75 ATR on the correct sides', () => {
    expect([base().stopLoss, base().takeProfit]).toEqual([96, 100.75]);
    expect([base('SHORT').stopLoss, base('SHORT').takeProfit]).toEqual([104, 99.25]);
  });

  it('closes at TP net of assumed costs', () => {
    const t = applyCandles(base(), [candle(T0, 100, 101, 99, 100.5)]);
    expect(t).toMatchObject({ status: 'WIN', exitReason: 'TP', exitPrice: 100.75 });
    expect(t.pnlUsdt).toBeCloseTo(30 * (0.0075 - 0.0012), 8);
  });

  it('counts SL when one candle touches both, and fills worse on a gap', () => {
    expect(applyCandles(base(), [candle(T0, 100, 102, 95, 101)])).toMatchObject({
      status: 'LOSS', exitReason: 'SL', exitPrice: 96,
    });
    expect(applyCandles(base('SHORT'), [candle(T0, 106, 107, 105, 106)]).exitPrice).toBe(106);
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
      candle(T0 + M5, 100, 101, 100, 101),
      candle(T0 + 2 * M5, 101, 101, 90, 90),
    ]);
    expect(t).toMatchObject({ exitReason: 'TP', exitTime: T0 + 2 * M5 - 1 });
  });

  it('closes by time after 48 hours', () => {
    expect(applyPrice(base(), 100.1, T0 + C.maxHoldMs)).toMatchObject({ exitReason: 'TIME' });
    expect(applyCandles(base(), [candle(T0 + C.maxHoldMs, 99, 120, 80, 100)])).toMatchObject({
      exitReason: 'TIME', exitPrice: 99,
    });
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
    fetchTickerPrice.mockRejectedValueOnce(new Error('offline'));
    const off = await stepAutoTrade(s, settings, T0 + 60_000);
    expect(off.state.trades[0]!.status).toBe('OPEN');
    expect(off.state.lastError).toContain('offline');
    const on = await stepAutoTrade(off.state, settings, T0 + 120_000);
    expect(on.state.trades[0]).toMatchObject({ status: 'WIN', exitReason: 'TP' });
  });

  it('sizes new trades from equity updated by the trade that just closed', async () => {
    const lost = { ...base('LONG', 'XRPUSDT'), marginUsdt: 100 };
    const s = { ...createAutoTradeState(50, T0), trades: [lost] };
    fetchTickerPrice.mockResolvedValue({ price: 95, fromCache: false });
    const { state } = await stepAutoTrade(s, settings, T0 + 60_000);
    const closed = state.trades[0]!;
    const opened = state.trades.find((t) => t.status === 'OPEN')!;
    expect(closed.pnlUsdt).toBeLessThan(0);
    expect(opened.marginUsdt).toBeCloseTo((50 + closed.pnlUsdt!) * 0.1765, 8);
    expect(opened).toMatchObject({ strategyId: C.strategyId, inputs: { coin: { atr: expect.any(Number) } } });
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
      plan: { slActual: 96, tp1Actual: 100.75, sizeActual: 10 },
    });
    expect(entry.plan.openReason).toContain(C.strategyId);
    const closed = applyCandles(trade, [candle(T0, 100, 101, 99, 100.5)]);
    expect(computeTradePnl(entry, closed.exitPrice!, 5).pnlUSDT).toBeCloseTo(closed.pnlUsdt!, 2);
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
  it('opens in the journal, closes at TP and moves the capital by the net PnL', async () => {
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

      vi.setSystemTime(T0 + 120_000);
      fetchTickerPrice.mockResolvedValue({ price: 700, fromCache: false });
      await runAutoTrade();
      expect(auto().map((e) => e.outcome.status)).toEqual(['WIN', 'WIN', 'WIN']);
      const pnl = auto().reduce((sum, e) => sum + e.outcome.pnlUSDT!, 0);
      expect(pnl).toBeGreaterThan(0);
      expect(store().settings.accountSize).toBeCloseTo(50 + pnl, 2);

      vi.setSystemTime(T0 + 180_000);
      await runAutoTrade();
      expect(auto()).toHaveLength(3);
      expect(store().settings.accountSize).toBeCloseTo(50 + pnl, 2);
    } finally {
      vi.useRealTimers();
      Platform.OS = os;
    }
  });
});
