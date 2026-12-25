import { describe, expect, it, vi } from 'vitest';

vi.mock('../binanceApi', () => ({ fetchKlines: vi.fn(), fetchTickerPrice: vi.fn() }));

import { buildAutoRuleRow } from './boardView';
import { HOUR_MS } from './config';
import { openTrade } from './engine';
import { resolveSignal } from './strategy';
import type { StrategySnapshot } from './types';

const CANDLE = 1_790_000_000_000 - (1_790_000_000_000 % HOUR_MS);
const NOW = CANDLE + HOUR_MS + 60_000;
const UP: StrategySnapshot = { close: 110, emaFast: 105, emaSlow: 100, rsi: 50, atr: 1 };
const DOWN: StrategySnapshot = { close: 90, emaFast: 95, emaSlow: 100, rsi: 50, atr: 1 };

const row = (coin: StrategySnapshot | null, btc: StrategySnapshot | null, trades = [] as never[], now = NOW, notional = 50) =>
  buildAutoRuleRow({ symbol: 'SOLUSDT', candle: CANDLE, coin, btc }, trades, now, notional);

const trade = (symbol: string) =>
  openTrade({
    symbol, direction: 'LONG', signalCandle: CANDLE, price: 100, inputs: { coin: UP, btc: UP },
    tickSize: 0.01, marginUsdt: 6, leverage: 5, now: NOW,
  });

describe('buildAutoRuleRow', () => {
  it('says when the capital is below the exchange minimum', () => {
    const coin = { ...UP, rsi: 20 };
    expect(row(coin, UP).note).toContain('sẽ tự vào lệnh');
    expect(row(coin, UP, [], NOW, 4).note).toContain('chưa đủ mức lệnh tối thiểu');
  });

  it('is READY exactly when the trading rule gives a signal, with every check met', () => {
    const values = [90, 100, 110];
    for (const close of values)
      for (const emaFast of values)
        for (const btcFast of values)
          for (const rsi of [20, 35, 50, 65, 80]) {
            const coin = { close, emaFast, emaSlow: 100, rsi, atr: 1 };
            const btc = { ...UP, emaFast: btcFast };
            const signal = resolveSignal(coin, btc);
            const r = row(coin, btc);
            expect(r.status === 'READY').toBe(signal != null);
            if (signal) {
              expect(r.direction).toBe(signal);
              expect(r.checks.every((c) => c.ok)).toBe(true);
            }
          }
  });

  it('names what is missing', () => {
    expect(row(UP, UP)).toMatchObject({ status: 'WAITING', direction: 'LONG', note: 'Chờ RSI dưới 35 để vào LONG' });
    expect(row(DOWN, DOWN)).toMatchObject({ status: 'WAITING', direction: 'SHORT', note: 'Chờ RSI trên 65 để vào SHORT' });
    expect(row(DOWN, UP)).toMatchObject({ status: 'NO_TREND', direction: null });
    expect(row(null, UP).status).toBe('NO_DATA');
  });

  it('explains why a ready pair is or is not traded', () => {
    const ready = { ...UP, rsi: 30 };
    const note = (trades: unknown[], now = NOW) => row(ready, UP, trades as never[], now).note;
    expect(note([])).toContain('tự vào lệnh');
    expect(note([], NOW + 20 * 60_000)).toContain('đã qua 10 phút');
    expect(note(['XRPUSDT', 'BNBUSDT', 'ETHUSDT'].map(trade))).toContain('đã đủ 3 lệnh');
    expect(note([{ ...trade('SOLUSDT'), status: 'WIN' }])).toContain('Đã vào và đóng');
    expect(row(ready, UP, [trade('SOLUSDT')] as never[]).status).toBe('RUNNING');
  });
});
